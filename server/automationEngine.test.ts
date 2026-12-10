import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer } from '../server.ts';
import { recoverStaleAutomationJobs } from './automationEngine.ts';
import { DEV_DEMO_PASSWORD } from './seed.ts';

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
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      appDb.sqlite.close();
    },
  };
}

test('Module 4: Automation engine seeds built-in rules, executes with idempotency, and enforces OWNER RBAC', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');
    const mgrToken = await srv.login('manager.cubao@roletangswerte.local');

    // Manager blocked (403)
    const mgrRes = await srv.request('/api/automation/overview', { token: mgrToken });
    assert.equal(mgrRes.status, 403);

    // Owner sees 8 built-in rules
    const ov = await srv.request('/api/automation/overview', { token: ownerToken });
    assert.equal(ov.status, 200);
    assert.equal(ov.data.rules.length, 8);
    const ledgerRule = ov.data.rules.find(
      (r: { ruleKey: string }) => r.ruleKey === 'financial_ledger_sync'
    );
    assert.ok(ledgerRule);

    // Manual execution with idempotency key
    const run1 = await srv.request(`/api/automation/rules/${ledgerRule.id}/run`, {
      method: 'POST',
      token: ownerToken,
      body: { idempotencyKey: 'manual-sync-test-001' },
    });
    assert.equal(run1.status, 200);
    assert.equal(run1.data.status, 'SUCCEEDED');
    assert.equal(run1.data.deduplicated, false);

    // Retry same idempotencyKey -> deduplicated (no duplicate execution!)
    const run2 = await srv.request(`/api/automation/rules/${ledgerRule.id}/run`, {
      method: 'POST',
      token: ownerToken,
      body: { idempotencyKey: 'manual-sync-test-001' },
    });
    assert.equal(run2.status, 200);
    assert.equal(run2.data.deduplicated, true);
    assert.equal(run2.data.jobId, run1.data.jobId);

    // Built-in rule cannot be deleted
    const delBuiltin = await srv.request(`/api/automation/rules/${ledgerRule.id}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(delBuiltin.status, 400);
  } finally {
    await srv.close();
  }
});

test('Module 4: Custom rule CRUD, scheduler tick deduplication, job retry/cancel, and restart lock recovery', async () => {
  const srv = await startTestServer();
  try {
    const ownerToken = await srv.login('owner@roletangswerte.local');

    // Create custom rule
    const createRes = await srv.request('/api/automation/rules', {
      method: 'POST',
      token: ownerToken,
      body: {
        name: 'Cubao Custom Low Stock Check',
        description: 'Branch 1 specific check',
        category: 'INVENTORY',
        triggerType: 'SCHEDULED',
        actionType: 'LOW_STOCK_SCAN',
        intervalMinutes: 30,
        maxRetries: 2,
        branchId: 1,
      },
    });
    assert.equal(createRes.status, 201);
    const customId = createRes.data.id as number;

    // Force it due now
    srv.appDb.sqlite
      .prepare(`UPDATE automation_rules SET next_run_at = datetime('now', '-1 minute') WHERE id = ?`)
      .run(customId);

    const tick1 = await srv.request('/api/automation/tick', { method: 'POST', token: ownerToken });
    assert.equal(tick1.status, 200);
    assert.ok(tick1.data.enqueuedCount >= 1);
    assert.ok(tick1.data.processedCount >= 1);

    // Simulate stale RUNNING jobs (1 retryable, 1 exhausted) left over from a crash
    const staleRetryId = Number(
      srv.appDb.sqlite
        .prepare(
          `INSERT INTO automation_jobs (rule_id, status, attempts, max_retries, locked_by, locked_at)
           VALUES (?, 'RUNNING', 1, 3, 'dead-worker', datetime('now', '-30 minutes'))`
        )
        .run(customId).lastInsertRowid
    );
    const staleExhaustedId = Number(
      srv.appDb.sqlite
        .prepare(
          `INSERT INTO automation_jobs (rule_id, status, attempts, max_retries, locked_by, locked_at)
           VALUES (?, 'RUNNING', 3, 3, 'dead-worker', datetime('now', '-30 minutes'))`
        )
        .run(customId).lastInsertRowid
    );

    const recovered = recoverStaleAutomationJobs(srv.appDb.sqlite, 10);
    assert.equal(recovered.requeued, 1);
    assert.equal(recovered.failed, 1);

    const r1 = srv.appDb.sqlite
      .prepare('SELECT status FROM automation_jobs WHERE id = ?')
      .get(staleRetryId) as { status: string };
    const r2 = srv.appDb.sqlite
      .prepare('SELECT status FROM automation_jobs WHERE id = ?')
      .get(staleExhaustedId) as { status: string };
    assert.equal(r1.status, 'PENDING');
    assert.equal(r2.status, 'FAILED');

    // Cancel pending job
    const cancelRes = await srv.request(`/api/automation/jobs/${staleRetryId}/cancel`, {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(cancelRes.status, 200);

    // Retry failed job -> succeeds cleanly
    const retryRes = await srv.request(`/api/automation/jobs/${staleExhaustedId}/retry`, {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.status, 'SUCCEEDED');

    // Delete custom rule succeeds
    const delRes = await srv.request(`/api/automation/rules/${customId}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    assert.equal(delRes.status, 200);
  } finally {
    await srv.close();
  }
});
