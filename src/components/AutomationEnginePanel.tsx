import React, { useCallback, useEffect, useState } from 'react';
import {
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
  Zap,
  Ban,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { BranchRecord } from '../shared/types.ts';

interface AutomationStats {
  enabledRules: number;
  totalRules: number;
  pendingJobs: number;
  runningJobs: number;
  succeededJobs: number;
  failedJobs: number;
  runsOk24h: number;
  runsFail24h: number;
}

interface AutomationRule {
  id: number;
  ruleKey: string;
  name: string;
  description: string;
  category: string;
  triggerType: string;
  intervalMinutes: number;
  actionType: string;
  branchId: number | null;
  branchName: string;
  isBuiltin: boolean;
  isEnabled: boolean;
  maxRetries: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
}

interface AutomationJob {
  id: number;
  ruleId: number;
  ruleName: string;
  category: string;
  actionType: string;
  idempotencyKey: string | null;
  triggerSource: string;
  status: string;
  attempts: number;
  maxRetries: number;
  scheduledFor: string;
  finishedAt: string | null;
  lastError: string | null;
  resultSummary: string | null;
  createdAt: string;
}

interface AutomationRun {
  id: number;
  jobId: number;
  ruleId: number;
  ruleName: string;
  category: string;
  attemptNo: number;
  status: string;
  durationMs: number;
  alertsCreated: number;
  recordsProcessed: number;
  summary: string;
  errorMessage: string | null;
  finishedAt: string;
}

interface AutomationEnginePanelProps {
  branches: BranchRecord[];
  onFeedback: (msg: string) => void;
  onError: (msg: string) => void;
}

const ACTION_OPTIONS = [
  { value: 'LEDGER_SYNC', label: 'Immutable Financial Ledger Sync', category: 'FINANCIAL' },
  { value: 'PNL_ANOMALY_SCAN', label: 'P&L Anomaly Scan', category: 'FINANCIAL' },
  { value: 'CASH_VARIANCE_SCAN', label: 'Cash Drawer Discrepancy Scan', category: 'FINANCIAL' },
  { value: 'LOW_STOCK_SCAN', label: 'Low-Stock & Depletion Scan', category: 'INVENTORY' },
  { value: 'EXPIRY_SCAN', label: 'Product Expiration Watchdog', category: 'INVENTORY' },
  { value: 'STALE_DRAWER_SCAN', label: 'Long-Open Cash Drawer Scan', category: 'BRANCH' },
  { value: 'PERMIT_EXPIRY_SCAN', label: 'Permit Renewal Scan', category: 'COMPLIANCE' },
  { value: 'DAILY_SUMMARY_SNAPSHOT', label: 'Daily Summary Notification', category: 'REPORTING' },
] as const;

function formatInterval(mins: number): string {
  if (mins >= 1440 && mins % 1440 === 0) return `Every ${mins / 1440}d`;
  if (mins >= 60 && mins % 60 === 0) return `Every ${mins / 60}h`;
  return `Every ${mins}m`;
}

function jobStatusClass(status: string): string {
  switch (status) {
    case 'SUCCEEDED':
      return 'text-emerald-700 font-semibold';
    case 'FAILED':
      return 'text-red-700 font-semibold';
    case 'RUNNING':
      return 'text-teal-700 font-semibold';
    case 'PENDING':
      return 'text-amber-700 font-medium';
    default:
      return 'text-slate-500';
  }
}

export function AutomationEnginePanel({
  branches,
  onFeedback,
  onError,
}: AutomationEnginePanelProps) {
  const [subTab, setSubTab] = useState<'rules' | 'jobs' | 'runs'>('rules');
  const [statusFilter, setStatusFilter] = useState('');
  const [stats, setStats] = useState<AutomationStats | null>(null);
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningRuleId, setRunningRuleId] = useState<number | null>(null);
  const [ticking, setTicking] = useState(false);

  // Create Custom Rule modal
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newAction, setNewAction] = useState<(typeof ACTION_OPTIONS)[number]['value']>('LOW_STOCK_SCAN');
  const [newTrigger, setNewTrigger] = useState<'SCHEDULED' | 'CONDITIONAL' | 'EVENT' | 'MANUAL'>('SCHEDULED');
  const [newInterval, setNewInterval] = useState(60);
  const [newRetries, setNewRetries] = useState(3);
  const [newBranchId, setNewBranchId] = useState<string>('');
  const [creating, setCreating] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const res = await apiRequest<{
        stats: AutomationStats;
        rules: AutomationRule[];
        jobs: AutomationJob[];
        runs: AutomationRun[];
      }>(`/api/automation/overview${qs}`);
      setStats(res.stats);
      setRules(res.rules);
      setJobs(res.jobs);
      setRuns(res.runs);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to load automation engine.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, onError]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  async function handleToggleRule(rule: AutomationRule) {
    try {
      await apiRequest(`/api/automation/rules/${rule.id}`, {
        method: 'PATCH',
        body: { isEnabled: !rule.isEnabled },
      });
      onFeedback(`${rule.name} ${rule.isEnabled ? 'paused' : 'enabled'}.`);
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to update rule.');
    }
  }

  async function handleRunRule(rule: AutomationRule) {
    setRunningRuleId(rule.id);
    try {
      const res = await apiRequest<{ status?: string; summary?: string; error?: string }>(
        `/api/automation/rules/${rule.id}/run`,
        { method: 'POST', body: {} }
      );
      if (res.status === 'SUCCEEDED') {
        onFeedback(`${rule.name}: ${res.summary || 'Completed.'}`);
      } else {
        onError(`${rule.name}: ${res.error || 'Execution failed.'}`);
      }
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to execute rule.');
    } finally {
      setRunningRuleId(null);
    }
  }

  async function handleRunTick() {
    setTicking(true);
    try {
      const res = await apiRequest<{ enqueuedCount: number; processedCount: number }>(
        '/api/automation/tick',
        { method: 'POST' }
      );
      onFeedback(
        `Scheduler tick complete: ${res.enqueuedCount} due rule(s) queued, ${res.processedCount} job(s) processed.`
      );
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to run scheduler tick.');
    } finally {
      setTicking(false);
    }
  }

  async function handleRetryJob(jobId: number) {
    try {
      const res = await apiRequest<{ status?: string; summary?: string }>(
        `/api/automation/jobs/${jobId}/retry`,
        { method: 'POST' }
      );
      onFeedback(`Job #${jobId} retried (${res.status}): ${res.summary ?? ''}`);
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to retry job.');
    }
  }

  async function handleCancelJob(jobId: number) {
    try {
      await apiRequest(`/api/automation/jobs/${jobId}/cancel`, { method: 'POST' });
      onFeedback(`Job #${jobId} cancelled.`);
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to cancel job.');
    }
  }

  async function handleDeleteRule(rule: AutomationRule) {
    try {
      await apiRequest(`/api/automation/rules/${rule.id}`, { method: 'DELETE' });
      onFeedback(`Deleted custom rule "${rule.name}".`);
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to delete rule.');
    }
  }

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const meta = ACTION_OPTIONS.find((a) => a.value === newAction)!;
      await apiRequest('/api/automation/rules', {
        method: 'POST',
        body: {
          name: newName.trim(),
          description: newDesc.trim(),
          category: meta.category,
          triggerType: newTrigger,
          actionType: newAction,
          intervalMinutes: newInterval,
          maxRetries: newRetries,
          branchId: newBranchId ? Number(newBranchId) : null,
        },
      });
      setShowCreate(false);
      setNewName('');
      setNewDesc('');
      onFeedback('Custom automation rule created.');
      await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to create rule.');
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* 4 Summary KPIs */}
      {stats && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500">Active Rules</div>
            <div className="font-mono tabular-nums text-2xl font-bold text-slate-900 mt-1">
              {stats.enabledRules} / {stats.totalRules}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">Persisted &amp; restart-safe</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500">Queued / Running</div>
            <div className="font-mono tabular-nums text-2xl font-bold text-teal-700 mt-1">
              {stats.pendingJobs} / {stats.runningJobs}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">DB-locked against duplicates</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500">Succeeded (24h)</div>
            <div className="font-mono tabular-nums text-2xl font-bold text-emerald-700 mt-1">
              {stats.runsOk24h}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">{stats.succeededJobs} total completed jobs</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500">Failed Jobs</div>
            <div
              className={`font-mono tabular-nums text-2xl font-bold mt-1 ${
                stats.failedJobs > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {stats.failedJobs}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">{stats.runsFail24h} failed attempt(s) in 24h</div>
          </div>
        </div>
      )}

      {/* Sub-navigation + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(
            [
              { id: 'rules', label: `Rules (${rules.length})` },
              { id: 'jobs', label: `Job Queue (${jobs.length})` },
              { id: 'runs', label: `Run History (${runs.length})` },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubTab(item.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                subTab === item.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-800"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Rule</span>
          </button>
          <button
            type="button"
            disabled={ticking}
            onClick={handleRunTick}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
          >
            <Zap className="w-3.5 h-3.5" />
            <span>{ticking ? 'Running...' : 'Run Due Jobs'}</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* RULES TABLE */}
      {subTab === 'rules' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                  <th className="py-2.5 px-4">Rule</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Scope</th>
                  <th className="py-2.5 px-3">Schedule</th>
                  <th className="py-2.5 px-3">Last Run</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rules.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 text-xs">{r.name}</div>
                      <div className="text-[11px] text-slate-500 max-w-md">{r.description}</div>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-700">{r.category}</td>
                    <td className="py-3 px-3 text-xs text-slate-600">{r.branchName}</td>
                    <td className="py-3 px-3 text-xs font-mono text-slate-700">
                      {r.triggerType === 'MANUAL' ? 'Manual only' : formatInterval(r.intervalMinutes)}
                    </td>
                    <td className="py-3 px-3 text-xs font-mono text-slate-500">
                      {r.lastRunAt ? r.lastRunAt.slice(0, 16) : 'Never'}
                    </td>
                    <td className="py-3 px-3 text-xs">
                      <button
                        type="button"
                        onClick={() => handleToggleRule(r)}
                        className={`px-2 py-1 rounded border text-[11px] font-medium ${
                          r.isEnabled
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {r.isEnabled ? 'Enabled' : 'Paused'}
                      </button>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={runningRuleId === r.id}
                          onClick={() => handleRunRule(r)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium disabled:opacity-50"
                        >
                          <Play className="w-3 h-3" />
                          <span>{runningRuleId === r.id ? 'Running...' : 'Run Now'}</span>
                        </button>
                        {!r.isBuiltin && (
                          <button
                            type="button"
                            aria-label={`Delete rule ${r.name}`}
                            onClick={() => handleDeleteRule(r)}
                            className="p-1.5 rounded-md border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* JOB QUEUE TABLE */}
      {subTab === 'jobs' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-700">Filter by status</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1 border border-slate-300 rounded-lg text-xs bg-white"
            >
              <option value="">All Statuses</option>
              <option value="PENDING">PENDING</option>
              <option value="RUNNING">RUNNING</option>
              <option value="SUCCEEDED">SUCCEEDED</option>
              <option value="FAILED">FAILED</option>
              <option value="CANCELLED">CANCELLED</option>
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 font-medium">
                  <th className="py-2.5 px-4">Job #</th>
                  <th className="py-2.5 px-3">Rule</th>
                  <th className="py-2.5 px-3">Trigger</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Attempts</th>
                  <th className="py-2.5 px-3">Result / Error</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jobs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 px-4 text-center text-slate-500">
                      No automation jobs recorded yet. Click &ldquo;Run Now&rdquo; on any rule to test.
                    </td>
                  </tr>
                ) : (
                  jobs.map((j) => (
                    <tr key={j.id}>
                      <td className="py-2.5 px-4 font-mono text-slate-600">#{j.id}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-900">{j.ruleName}</div>
                        {j.idempotencyKey && (
                          <div className="text-[10px] font-mono text-slate-400">{j.idempotencyKey}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">{j.triggerSource}</td>
                      <td className={`py-2.5 px-3 ${jobStatusClass(j.status)}`}>{j.status}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {j.attempts}/{j.maxRetries}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 max-w-sm">
                        {j.lastError ? (
                          <span className="text-red-700">{j.lastError}</span>
                        ) : (
                          j.resultSummary || 'Waiting in queue'
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {(j.status === 'FAILED' || j.status === 'CANCELLED') && (
                          <button
                            type="button"
                            onClick={() => handleRetryJob(j.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-700"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Retry</span>
                          </button>
                        )}
                        {j.status === 'PENDING' && (
                          <button
                            type="button"
                            onClick={() => handleCancelJob(j.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 hover:bg-red-50 text-red-700"
                          >
                            <Ban className="w-3 h-3" />
                            <span>Cancel</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* EXECUTION HISTORY TABLE */}
      {subTab === 'runs' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 font-medium">
                  <th className="py-2.5 px-4">Finished</th>
                  <th className="py-2.5 px-3">Rule</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Duration</th>
                  <th className="py-2.5 px-3 text-right">Records</th>
                  <th className="py-2.5 px-3 text-right">Alerts</th>
                  <th className="py-2.5 px-4">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 px-4 text-center text-slate-500">
                      No execution history yet.
                    </td>
                  </tr>
                ) : (
                  runs.map((ar) => (
                    <tr key={ar.id}>
                      <td className="py-2.5 px-4 font-mono text-slate-500">{ar.finishedAt.slice(0, 19)}</td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        {ar.ruleName}{' '}
                        <span className="font-mono text-[10px] text-slate-400">
                          (job #{ar.jobId} · try {ar.attemptNo})
                        </span>
                      </td>
                      <td className={`py-2.5 px-3 ${jobStatusClass(ar.status)}`}>{ar.status}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {ar.durationMs}ms
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{ar.recordsProcessed}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{ar.alertsCreated}</td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {ar.errorMessage ? (
                          <span className="text-red-700">{ar.errorMessage}</span>
                        ) : (
                          ar.summary
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* CREATE CUSTOM RULE MODAL */}
      {showCreate && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create Automation Rule"
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-[2px] flex items-center justify-center p-4"
        >
          <div className="rs-premium-card rs-iphone-card w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                New Automation Rule
              </h3>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowCreate(false)}
                className="p-1 rounded text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateRule} className="space-y-3">
              <div>
                <label htmlFor="ar-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Rule Name
                </label>
                <input
                  id="ar-name"
                  required
                  minLength={3}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. Cebu Hourly Stock Check"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="ar-action" className="block text-xs font-medium text-slate-700 mb-1">
                  Workflow Action
                </label>
                <select
                  id="ar-action"
                  value={newAction}
                  onChange={(e) => setNewAction(e.target.value as typeof newAction)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {ACTION_OPTIONS.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label} ({a.category})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ar-trigger" className="block text-xs font-medium text-slate-700 mb-1">
                    Trigger Type
                  </label>
                  <select
                    id="ar-trigger"
                    value={newTrigger}
                    onChange={(e) => setNewTrigger(e.target.value as typeof newTrigger)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="SCHEDULED">Scheduled</option>
                    <option value="CONDITIONAL">Conditional</option>
                    <option value="EVENT">Event</option>
                    <option value="MANUAL">Manual Only</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="ar-branch" className="block text-xs font-medium text-slate-700 mb-1">
                    Branch Scope
                  </label>
                  <select
                    id="ar-branch"
                    value={newBranchId}
                    onChange={(e) => setNewBranchId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="">All Branches</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ar-int" className="block text-xs font-medium text-slate-700 mb-1">
                    Interval (minutes)
                  </label>
                  <input
                    id="ar-int"
                    type="number"
                    min={5}
                    max={10080}
                    required
                    value={newInterval}
                    onChange={(e) => setNewInterval(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="ar-ret" className="block text-xs font-medium text-slate-700 mb-1">
                    Max Retries
                  </label>
                  <input
                    id="ar-ret"
                    type="number"
                    min={0}
                    max={10}
                    required
                    value={newRetries}
                    onChange={(e) => setNewRetries(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="ar-desc" className="block text-xs font-medium text-slate-700 mb-1">
                  Description (Optional)
                </label>
                <input
                  id="ar-desc"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Short note on what this rule monitors"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
                >
                  {creating ? 'Creating...' : 'Create Rule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
