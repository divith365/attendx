'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Eye, EyeOff, PartyPopper, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  formatDobDisplay,
  type GreetingEffect,
  type Tenant,
  type TenantGreeting,
} from '@attendance/shared';
import { ApiError, apiRequest } from '@/lib/api';
import { GreetingCelebrationBanner } from '@/components/employee/BirthdayCelebration';

interface GreetingsManagerCardProps {
  mode: 'admin' | 'superadmin';
  tenants?: Tenant[];
}

const EFFECT_LABELS: Record<GreetingEffect, string> = {
  both: 'Confetti + Balloons',
  confetti: 'Confetti Burst Only',
  balloons: 'Floating Balloons Only',
  none: 'Banner Only',
};

export function GreetingsManagerCard({ mode, tenants = [] }: GreetingsManagerCardProps) {
  const basePath = mode === 'superadmin' ? '/api/superadmin/greetings' : '/api/admin/greetings';
  const [greetings, setGreetings] = useState<TenantGreeting[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [showDate, setShowDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [effect, setEffect] = useState<GreetingEffect>('both');
  const [targetTenantId, setTargetTenantId] = useState<string>('');
  const [showPreviewEffects, setShowPreviewEffects] = useState(false);
  const [previewTrigger, setPreviewTrigger] = useState(0);

  const loadGreetings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ greetings: TenantGreeting[] }>(basePath);
      setGreetings(data.greetings || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load greetings');
    } finally {
      setLoading(false);
    }
  }, [basePath]);

  useEffect(() => {
    void loadGreetings();
  }, [loadGreetings]);

  const resetForm = () => {
    const today = new Date().toISOString().slice(0, 10);
    setEditingId(null);
    setTitle('');
    setMessage('');
    setShowDate(today);
    setEndDate(today);
    setEffect('both');
    setTargetTenantId('');
    setShowPreviewEffects(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (endDate && endDate < showDate) {
      setError('To Date cannot be before From Date');
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        title: title.trim(),
        message: message.trim() || null,
        show_date: showDate,
        end_date: endDate || showDate,
        effect,
      };
      if (mode === 'superadmin') {
        payload.tenant_id = targetTenantId || null;
      }
      if (editingId) {
        await apiRequest(`${basePath}/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest(basePath, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      resetForm();
      await loadGreetings();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save greeting');
    } finally {
      setSaving(false);
    }
  };

  const handleEdit = (g: TenantGreeting) => {
    setEditingId(g.id);
    setTitle(g.title);
    setMessage(g.message || '');
    setShowDate(g.show_date);
    setEndDate(g.end_date || g.show_date);
    setEffect(g.effect);
    setTargetTenantId(g.tenant_id || '');
    setError(null);
  };

  const handleToggleActive = async (g: TenantGreeting) => {
    try {
      await apiRequest(`${basePath}/${g.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: g.active === 1 ? 0 : 1 }),
      });
      await loadGreetings();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update status');
    }
  };

  const handleDelete = async (g: TenantGreeting) => {
    try {
      await apiRequest(`${basePath}/${g.id}`, { method: 'DELETE' });
      if (editingId === g.id) resetForm();
      await loadGreetings();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete greeting');
    }
  };

  const previewTitle = title.trim() || 'Wish you all a Happy Ayudha Pooja! 🙏';
  const previewMessage =
    message.trim() || 'Wishing everyone joy, health, and prosperity.';

  return (
    <section className="rounded-2xl bg-white p-5 shadow-sm">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-purple-100 text-purple-600">
            <PartyPopper className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">
                Festival &amp; Custom Greetings
              </h3>
              {greetings.length > 0 && (
                <span className="rounded-full bg-purple-50 px-2 py-0.5 text-[11px] font-semibold text-purple-700">
                  {greetings.length}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Schedule festive wishes (e.g. Ayudha Pooja, Diwali, New Year) on a chosen date range.
            </p>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700">
          {expanded ? (
            <>
              Hide <ChevronUp className="h-4 w-4" />
            </>
          ) : (
            <>
              Manage <ChevronDown className="h-4 w-4" />
            </>
          )}
        </span>
      </button>

      {expanded && (
        <div className="mt-4 space-y-4">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block text-xs font-semibold text-slate-700 sm:col-span-2">
            Greeting Title *
            <input
              type="text"
              required
              minLength={2}
              maxLength={120}
              placeholder="e.g. Wish you all a Happy Ayudha Pooja! 🙏"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-semibold text-slate-700 sm:col-span-2">
            Subtitle / Message (optional)
            <input
              type="text"
              maxLength={300}
              placeholder="e.g. Wishing our students and staff a wonderful celebration!"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-semibold text-slate-700">
            From Date * {showDate ? `(${formatDobDisplay(showDate)})` : ''}
            <input
              type="date"
              required
              value={showDate}
              onChange={(e) => {
                const next = e.target.value;
                setShowDate(next);
                if (!endDate || endDate < next) {
                  setEndDate(next);
                }
              }}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-semibold text-slate-700">
            To Date * {endDate ? `(${formatDobDisplay(endDate)})` : ''}
            <input
              type="date"
              required
              min={showDate}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            />
          </label>

          <label className="block text-xs font-semibold text-slate-700 sm:col-span-2">
            Celebration Effect
            <select
              value={effect}
              onChange={(e) => setEffect(e.target.value as GreetingEffect)}
              className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            >
              <option value="both">Confetti + Floating Balloons</option>
              <option value="confetti">Confetti Burst Only</option>
              <option value="balloons">Floating Balloons Only</option>
              <option value="none">Banner Only (No Animation)</option>
            </select>
          </label>

          {mode === 'superadmin' && (
            <label className="block text-xs font-semibold text-slate-700 sm:col-span-2">
              Target Organization
              <select
                value={targetTenantId}
                onChange={(e) => setTargetTenantId(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">All Organizations (Global Broadcast)</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.slug})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {/* Live Preview */}
        <div className="space-y-2 rounded-xl border border-dashed border-purple-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-purple-600">
              Live Preview (
              {endDate && endDate !== showDate
                ? `${formatDobDisplay(showDate)} → ${formatDobDisplay(endDate)}`
                : formatDobDisplay(showDate)}
              )
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowPreviewEffects((v) => !v);
                  if (!showPreviewEffects) {
                    setPreviewTrigger((n) => n + 1);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-1 text-xs font-semibold text-purple-700 hover:bg-purple-100"
              >
                {showPreviewEffects ? (
                  <>
                    <EyeOff className="h-3.5 w-3.5" /> Stop Preview Effect
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" /> Preview Effect
                  </>
                )}
              </button>
              {showPreviewEffects && (effect === 'both' || effect === 'confetti') && (
                <button
                  type="button"
                  onClick={() => setPreviewTrigger((n) => n + 1)}
                  className="inline-flex items-center gap-1 rounded-lg bg-purple-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-purple-700"
                >
                  <Sparkles className="h-3.5 w-3.5" /> Pop Again
                </button>
              )}
            </div>
          </div>

          <GreetingCelebrationBanner
            title={previewTitle}
            message={previewMessage}
            effect={showPreviewEffects ? effect : 'none'}
            variant="festival"
            previewTrigger={showPreviewEffects ? previewTrigger : 0}
          />
        </div>

        <div className="flex items-center justify-end gap-2">
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel Edit
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {saving ? 'Saving...' : editingId ? 'Update Greeting' : 'Schedule Greeting'}
          </button>
        </div>
      </form>

      {/* Scheduled List */}
      <div className="space-y-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Scheduled Greetings ({greetings.length})
        </h4>
        {loading ? (
          <p className="text-xs text-slate-500">Loading...</p>
        ) : greetings.length === 0 ? (
          <p className="text-xs text-slate-500">No greetings scheduled yet.</p>
        ) : (
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {greetings.map((g) => (
              <div
                key={g.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{g.title}</span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                      {g.end_date && g.end_date !== g.show_date
                        ? `${formatDobDisplay(g.show_date)} → ${formatDobDisplay(g.end_date)}`
                        : formatDobDisplay(g.show_date)}
                    </span>
                    <span className="rounded-full bg-purple-50 px-2 py-0.5 text-[11px] font-medium text-purple-700">
                      {EFFECT_LABELS[g.effect]}
                    </span>
                    {mode === 'superadmin' && (
                      <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                        {g.tenant_name || 'All Organizations'}
                      </span>
                    )}
                    {g.active !== 1 && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                        Paused
                      </span>
                    )}
                  </div>
                  {g.message && <p className="mt-0.5 truncate text-slate-500">{g.message}</p>}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleActive(g)}
                    className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {g.active === 1 ? 'Pause' : 'Activate'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEdit(g)}
                    title="Edit"
                    className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(g)}
                    title="Delete"
                    className="rounded-lg border border-red-200 p-1.5 text-red-600 hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
        </div>
      )}
    </section>
  );
}
