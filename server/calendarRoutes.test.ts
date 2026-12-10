import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from '../server.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';
import { addDaysIso, getTodayIsoInTimezone } from '../src/shared/calendarHelpers.ts';

async function startTestServer() {
  const { app, appDb } = await createServer({ dbPath: ':memory:' });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function request(
    path: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts?.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(opts?.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json()
      : await res.text();
    return { status: res.status, data };
  }

  async function login(email: string) {
    const res = await request('/api/auth/login', {
      method: 'POST',
      body: { email, password: DEV_DEMO_PASSWORD },
    });
    assert.equal(res.status, 200);
    return res.data.token as string;
  }

  return {
    appDb,
    request,
    login,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          appDb.sqlite.close();
          resolve();
        });
      }),
  };
}

test('Calendar CRUD, occurrenceKey deduplication, recurring expansion, and single-occurrence completion', async () => {
  const srv = await startTestServer();
  try {
    const unauth = await srv.request('/api/calendar/events');
    assert.equal(unauth.status, 401);

    const ownerToken = await srv.login('owner@roletangswerte.local');

    // Create weekly recurring event
    const createRes = await srv.request('/api/calendar/events', {
      method: 'POST',
      token: ownerToken,
      body: {
        title: 'Weekly Cash & Stock Audit',
        category: 'FINANCE',
        priority: 'HIGH',
        startDate: '2026-12-01',
        endDate: '2026-12-01',
        allDay: false,
        startTime: '08:30',
        endTime: '09:30',
        timezone: 'Asia/Manila',
        recurrenceRule: 'WEEKLY',
        recurrenceInterval: 1,
        recurrenceUntil: '2026-12-22',
        occurrenceKey: 'audit-series-dec-2026',
      },
    });
    assert.equal(createRes.status, 201);
    const parentId = createRes.data.event.id as number;

    // Duplicate occurrenceKey blocked with 409
    const dupRes = await srv.request('/api/calendar/events', {
      method: 'POST',
      token: ownerToken,
      body: {
        title: 'Duplicate Audit',
        startDate: '2026-12-01',
        occurrenceKey: 'audit-series-dec-2026',
      },
    });
    assert.equal(dupRes.status, 409);

    // Fetch December range -> 4 expanded occurrences (1, 8, 15, 22)
    const listRes = await srv.request(
      '/api/calendar/events?startDate=2026-12-01&endDate=2026-12-31',
      { token: ownerToken }
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.events.length, 4);
    assert.deepEqual(
      listRes.data.events.map((e: { startDate: string }) => e.startDate),
      ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22']
    );

    // Complete single virtual occurrence (2026-12-08) twice -> no duplicate rows created
    const comp1 = await srv.request(`/api/calendar/events/${parentId}/complete-occurrence`, {
      method: 'POST',
      token: ownerToken,
      body: { occurrenceDate: '2026-12-08', status: 'COMPLETED' },
    });
    assert.equal(comp1.status, 200);
    assert.equal(comp1.data.event.status, 'COMPLETED');

    const comp2 = await srv.request(`/api/calendar/events/${parentId}/complete-occurrence`, {
      method: 'POST',
      token: ownerToken,
      body: { occurrenceDate: '2026-12-08', status: 'COMPLETED' },
    });
    assert.equal(comp2.status, 200);
    assert.equal(comp2.data.event.id, comp1.data.event.id);

    // Listing December still shows exactly 4 items, with Dec 8 COMPLETED and others SCHEDULED
    const listAfter = await srv.request(
      '/api/calendar/events?startDate=2026-12-01&endDate=2026-12-31',
      { token: ownerToken }
    );
    assert.equal(listAfter.data.events.length, 4);
    const dec8 = listAfter.data.events.find(
      (e: { startDate: string }) => e.startDate === '2026-12-08'
    );
    const dec15 = listAfter.data.events.find(
      (e: { startDate: string }) => e.startDate === '2026-12-15'
    );
    assert.equal(dec8.status, 'COMPLETED');
    assert.equal(dec8.isVirtual, false);
    assert.equal(dec15.status, 'SCHEDULED');
    assert.equal(dec15.isVirtual, true);

    // Deleting parent cascades to materialized occurrence cleanly
    const delRes = await srv.request(`/api/calendar/events/${parentId}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(delRes.status, 200);

    const remaining = srv.appDb.sqlite
      .prepare(`SELECT COUNT(*) as c FROM calendar_events`)
      .get() as { c: number };
    assert.equal(remaining.c, 0);
  } finally {
    await srv.close();
  }
});

test('Calendar permit renewal sync is idempotent and reminder scan creates deduplicated notifications', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const todayIso = getTodayIsoInTimezone('Asia/Manila');

    // First permit sync imports demo permits
    const sync1 = await srv.request('/api/calendar/sync-permits', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(sync1.status, 200);
    assert.ok(sync1.data.scanned >= 1);
    assert.equal(sync1.data.created, sync1.data.scanned);

    // Second sync creates 0 duplicates
    const sync2 = await srv.request('/api/calendar/sync-permits', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.data.created, 0);
    assert.equal(sync2.data.skipped, sync1.data.scanned);

    // Create one overdue event and one upcoming tomorrow event with 24h reminder
    await srv.request('/api/calendar/events', {
      method: 'POST',
      token: ownerToken,
      body: {
        title: 'Overdue Safe Count',
        category: 'FINANCE',
        priority: 'URGENT',
        startDate: addDaysIso(todayIso, -2),
        endDate: addDaysIso(todayIso, -2),
      },
    });
    await srv.request('/api/calendar/events', {
      method: 'POST',
      token: ownerToken,
      body: {
        title: 'Tomorrow Restock Check',
        category: 'INVENTORY',
        priority: 'MEDIUM',
        startDate: addDaysIso(todayIso, 1),
        endDate: addDaysIso(todayIso, 1),
        reminderMinutesBefore: 1440,
      },
    });

    const rem1 = await srv.request('/api/calendar/reminders/run', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(rem1.status, 200);
    assert.ok(rem1.data.remindersSent >= 2);
    assert.ok(rem1.data.overdueAlerted >= 1);

    // Re-running within 24h produces 0 duplicate notifications
    const rem2 = await srv.request('/api/calendar/reminders/run', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(rem2.status, 200);
    assert.equal(rem2.data.remindersSent, 0);
  } finally {
    await srv.close();
  }
});

test('Calendar enforces RBAC branch isolation, cashier task-only updates, and formula-safe CSV export', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const managerToken = await srv.login('manager.cubao@roletangswerte.local');
    const cashierToken = await srv.login('cashier.cubao@roletangswerte.local');

    const branches = srv.appDb.sqlite
      .prepare(`SELECT id, code FROM branches ORDER BY id ASC`)
      .all() as unknown as Array<{ id: number; code: string }>;
    assert.ok(branches.length >= 2);
    const branch1 = branches[0].id;
    const branch2 = branches[1].id;

    const cashierRow = srv.appDb.sqlite
      .prepare(`SELECT id FROM users WHERE email = 'cashier.cubao@roletangswerte.local'`)
      .get() as { id: number };

    // Cashier cannot create events (403)
    const cashierCreate = await srv.request('/api/calendar/events', {
      method: 'POST',
      token: cashierToken,
      body: { title: 'Unauthorized Event', startDate: '2026-12-10' },
    });
    assert.equal(cashierCreate.status, 403);

    // Owner creates an event on branch1 assigned to cashier, and a formula-injection title on branch2
    const ev1 = await srv.request('/api/calendar/events', {
      method: 'POST',
      token: ownerToken,
      body: {
        title: 'Clean Tablet Stand',
        branchId: branch1,
        assignedUserId: cashierRow.id,
        startDate: '2026-12-10',
      },
    });
    assert.equal(ev1.status, 201);

    const ev2 = await srv.request('/api/calendar/events', {
      method: 'POST',
      token: ownerToken,
      body: {
        title: '=HYPERLINK("http://evil.test","Click")',
        branchId: branch2,
        startDate: '2026-12-10',
      },
    });
    assert.equal(ev2.status, 201);

    // Manager (branch1) cannot query or delete branch2 event
    const mgrCrossQuery = await srv.request(
      `/api/calendar/events?startDate=2026-12-01&endDate=2026-12-31&branchId=${branch2}`,
      { token: managerToken }
    );
    assert.equal(mgrCrossQuery.status, 403);

    const mgrCrossDelete = await srv.request(`/api/calendar/events/${ev2.data.event.id}`, {
      method: 'DELETE',
      token: managerToken,
    });
    assert.equal(mgrCrossDelete.status, 403);

    // Cashier can mark own assigned task COMPLETED, but cannot rename title
    const cashierRename = await srv.request(`/api/calendar/events/${ev1.data.event.id}`, {
      method: 'PATCH',
      token: cashierToken,
      body: { title: 'Hacked Title' },
    });
    assert.equal(cashierRename.status, 403);

    const cashierDone = await srv.request(`/api/calendar/events/${ev1.data.event.id}`, {
      method: 'PATCH',
      token: cashierToken,
      body: { status: 'COMPLETED' },
    });
    assert.equal(cashierDone.status, 200);
    assert.equal(cashierDone.data.event.status, 'COMPLETED');

    // CSV export neutralizes formula injection
    const csvRes = await srv.request(
      '/api/calendar/export.csv?startDate=2026-12-01&endDate=2026-12-31',
      { token: ownerToken }
    );
    assert.equal(csvRes.status, 200);
    assert.ok(typeof csvRes.data === 'string');
    assert.ok(csvRes.data.includes("'=HYPERLINK("));
  } finally {
    await srv.close();
  }
});
