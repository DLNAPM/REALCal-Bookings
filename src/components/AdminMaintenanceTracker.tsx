import React, { useState, useEffect, useMemo } from 'react';
import {
  Wrench,
  Calendar,
  Mail,
  MessageSquare,
  Bell,
  BellRing,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Save,
  Send,
  Loader2,
  Plus,
  X,
  RefreshCw,
  Building2,
  Snowflake,
  Droplets,
  Wind,
  KeyRound,
  Flame,
  Check
} from 'lucide-react';
import { Property, PropertyManager } from '../types';
import { KNOWN_PROPERTY_PROFILES } from '../data/propertyLocations';
import { cn } from '../lib/utils';

export type MaintenanceItemKey =
  | 'refrigerator_filter'
  | 'kitchen_sink_water_filter'
  | 'ac_filter'
  | 'smartlock_batteries'
  | 'smoke_alarm_batteries';

export interface MaintenanceItemRecord {
  lastInstalledDate: string;
  intervalDays: number;
  notes: string;
  lastReminderSentAt: string | null;
  lastReminderForDate: string | null;
}

export interface PropertyMaintenanceSchedule {
  propertyId: string;
  propertyName: string;
  reminderLeadDays: number;
  emailRemindersEnabled: boolean;
  smsRemindersEnabled: boolean;
  autoRemindersEnabled: boolean;
  recipientEmails: string[];
  recipientPhones: string[];
  items: Record<MaintenanceItemKey, MaintenanceItemRecord>;
  updatedAt?: string;
  updatedBy?: string;
}

interface MaintenanceItemDefinition {
  key: MaintenanceItemKey;
  label: string;
  shortLabel: string;
  defaultIntervalDays: number;
  placeholderNote: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  accentBg: string;
  accentText: string;
}

export const MAINTENANCE_ITEMS: MaintenanceItemDefinition[] = [
  {
    key: 'refrigerator_filter',
    label: 'Refrigerator Filters',
    shortLabel: 'Refrig. Filter',
    defaultIntervalDays: 180,
    placeholderNote: 'e.g., GE MWF / EveryDrop Filter 1 (6 mos)',
    icon: Snowflake,
    accentBg: 'bg-sky-50 border-sky-200',
    accentText: 'text-sky-600',
  },
  {
    key: 'kitchen_sink_water_filter',
    label: 'Kitchen Sink Water Filters',
    shortLabel: 'Kitchen Water Filter',
    defaultIntervalDays: 180,
    placeholderNote: 'e.g., Under-sink inline carbon cartridge (6 mos)',
    icon: Droplets,
    accentBg: 'bg-cyan-50 border-cyan-200',
    accentText: 'text-cyan-600',
  },
  {
    key: 'ac_filter',
    label: 'Air Conditioner Filters',
    shortLabel: 'AC Filter',
    defaultIntervalDays: 90,
    placeholderNote: 'e.g., 16x25x1 MERV 11 pleated filter (3 mos)',
    icon: Wind,
    accentBg: 'bg-indigo-50 border-indigo-200',
    accentText: 'text-indigo-600',
  },
  {
    key: 'smartlock_batteries',
    label: 'SmartLock Batteries',
    shortLabel: 'SmartLock Batteries',
    defaultIntervalDays: 180,
    placeholderNote: 'e.g., 4x AA Alkaline / Lithium per lock (6 mos)',
    icon: KeyRound,
    accentBg: 'bg-amber-50 border-amber-200',
    accentText: 'text-amber-600',
  },
  {
    key: 'smoke_alarm_batteries',
    label: 'Smoke Alarm Batteries',
    shortLabel: 'Smoke Alarm Batteries',
    defaultIntervalDays: 365,
    placeholderNote: 'e.g., 9V / AA lithium backup cells (12 mos)',
    icon: Flame,
    accentBg: 'bg-rose-50 border-rose-200',
    accentText: 'text-rose-600',
  },
];

const INTERVAL_OPTIONS = [
  { value: 30, label: 'Every 30 days (1 mo)' },
  { value: 60, label: 'Every 60 days (2 mos)' },
  { value: 90, label: 'Every 90 days (3 mos)' },
  { value: 120, label: 'Every 120 days (4 mos)' },
  { value: 180, label: 'Every 180 days (6 mos)' },
  { value: 270, label: 'Every 270 days (9 mos)' },
  { value: 365, label: 'Every 365 days (12 mos)' },
];

const LEAD_DAYS_OPTIONS = [
  { value: 7, label: '7 days before due' },
  { value: 14, label: '14 days before due' },
  { value: 21, label: '21 days before due' },
  { value: 30, label: '30 days before due' },
];

interface AdminMaintenanceTrackerProps {
  currentUser: { email?: string; displayName?: string; role?: string } | null;
  properties: Property[];
  propertyManagers: PropertyManager[];
  ceoContact?: string;
  pmContact?: string;
  defaultContactEmail?: string;
  defaultContactPhone?: string;
  onAlertCountChange?: (count: number) => void;
}

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysToDateString(dateStr: string, days: number): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, '0');
  const nd = String(dt.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

function formatReadableDate(dateStr: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '—';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function computeItemStatus(
  item: MaintenanceItemRecord,
  leadDays: number
): {
  status: 'unset' | 'overdue' | 'due_soon' | 'ok';
  nextDueDate: string;
  daysRemaining: number | null;
} {
  if (!item.lastInstalledDate || !/^\d{4}-\d{2}-\d{2}$/.test(item.lastInstalledDate)) {
    return { status: 'unset', nextDueDate: '', daysRemaining: null };
  }
  const interval = Math.max(7, Number(item.intervalDays) || 180);
  const nextDueDate = addDaysToDateString(item.lastInstalledDate, interval);
  const [y, m, d] = nextDueDate.split('-').map(Number);
  const dueMidnight = new Date(y, m - 1, d).getTime();
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const daysRemaining = Math.round((dueMidnight - todayMidnight) / (1000 * 60 * 60 * 24));

  if (daysRemaining < 0) {
    return { status: 'overdue', nextDueDate, daysRemaining };
  }
  if (daysRemaining <= leadDays) {
    return { status: 'due_soon', nextDueDate, daysRemaining };
  }
  return { status: 'ok', nextDueDate, daysRemaining };
}

function extractEmail(raw?: string): string {
  const m = (raw || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m ? m[0].trim() : '';
}

function extractPhone(raw?: string): string {
  const m = (raw || '').match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/);
  return m ? m[0].trim() : '';
}

function createDefaultItems(): Record<MaintenanceItemKey, MaintenanceItemRecord> {
  const items = {} as Record<MaintenanceItemKey, MaintenanceItemRecord>;
  MAINTENANCE_ITEMS.forEach((def) => {
    items[def.key] = {
      lastInstalledDate: '',
      intervalDays: def.defaultIntervalDays,
      notes: '',
      lastReminderSentAt: null,
      lastReminderForDate: null,
    };
  });
  return items;
}

export const AdminMaintenanceTracker: React.FC<AdminMaintenanceTrackerProps> = ({
  currentUser,
  properties,
  propertyManagers,
  ceoContact,
  pmContact,
  defaultContactEmail,
  defaultContactPhone,
  onAlertCountChange,
}) => {
  // Combine Firestore properties + known flagship/test profiles so every property is selectable
  const selectableProperties = useMemo(() => {
    const list: { id: string; name: string; location: string; isTestProperty?: boolean }[] = [];
    properties.forEach((p) => {
      list.push({
        id: p.id,
        name: p.name,
        location: p.location || '',
        isTestProperty: p.isTestProperty,
      });
    });
    KNOWN_PROPERTY_PROFILES.forEach((kp) => {
      const exists = list.some(
        (p) => p.id === kp.id || p.name.toLowerCase() === kp.name.toLowerCase()
      );
      if (!exists) {
        list.push({
          id: kp.id,
          name: kp.name,
          location: kp.address,
          isTestProperty: kp.isTestProperty,
        });
      }
    });
    return list;
  }, [properties]);

  // Default admin contact directory derived from Property Managers + Leadership
  const suggestedAdminRecipients = useMemo(() => {
    const emails = new Set<string>();
    const phones = new Set<string>();
    propertyManagers.forEach((pm) => {
      if (pm.enabled !== false) {
        if (pm.email?.trim()) emails.add(pm.email.trim());
        if (pm.phone?.trim()) phones.add(pm.phone.trim());
      }
    });
    [currentUser?.email, defaultContactEmail, extractEmail(ceoContact), extractEmail(pmContact)].forEach(
      (e) => {
        if (e && e.trim()) emails.add(e.trim());
      }
    );
    [defaultContactPhone, extractPhone(ceoContact), extractPhone(pmContact)].forEach((p) => {
      if (p && p.trim()) phones.add(p.trim());
    });
    return {
      emails: Array.from(emails),
      phones: Array.from(phones),
    };
  }, [propertyManagers, currentUser?.email, defaultContactEmail, defaultContactPhone, ceoContact, pmContact]);

  const [selectedPropertyId, setSelectedPropertyId] = useState<string>('');
  const [schedulesByProperty, setSchedulesByProperty] = useState<Record<string, PropertyMaintenanceSchedule>>({});
  const [loadingSchedules, setLoadingSchedules] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [sendingReminder, setSendingReminder] = useState<boolean>(false);
  const [sendingItemKey, setSendingItemKey] = useState<MaintenanceItemKey | null>(null);
  const [sendingAllDue, setSendingAllDue] = useState<boolean>(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [newEmailInput, setNewEmailInput] = useState<string>('');
  const [newPhoneInput, setNewPhoneInput] = useState<string>('');

  // Select first property automatically
  useEffect(() => {
    if (!selectedPropertyId && selectableProperties.length > 0) {
      setSelectedPropertyId(selectableProperties[0].id);
    }
  }, [selectableProperties, selectedPropertyId]);

  const authHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      'x-user-email': currentUser?.email || '',
      'x-user-role': currentUser?.role || 'admin',
    }),
    [currentUser?.email, currentUser?.role]
  );

  const loadSchedules = async () => {
    setLoadingSchedules(true);
    try {
      const res = await fetch('/api/maintenance-schedules', {
        headers: authHeaders,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data?.success && Array.isArray(data.schedules)) {
        const mapped: Record<string, PropertyMaintenanceSchedule> = {};
        data.schedules.forEach((s: PropertyMaintenanceSchedule) => {
          if (s?.propertyId) {
            mapped[s.propertyId] = {
              ...s,
              items: {
                ...createDefaultItems(),
                ...(s.items || {}),
              },
            };
          }
        });
        setSchedulesByProperty(mapped);
      }
    } catch (err) {
      console.warn('Could not load maintenance schedules:', err);
    } finally {
      setLoadingSchedules(false);
    }
  };

  useEffect(() => {
    if (currentUser?.email) {
      loadSchedules();
    }
  }, [currentUser?.email]);

  const buildScheduleForProperty = (propId: string): PropertyMaintenanceSchedule => {
    const existing = schedulesByProperty[propId];
    const propInfo = selectableProperties.find((p) => p.id === propId);
    if (existing) {
      return {
        ...existing,
        propertyName: propInfo?.name || existing.propertyName || propId,
        items: {
          ...createDefaultItems(),
          ...(existing.items || {}),
        },
      };
    }
    return {
      propertyId: propId,
      propertyName: propInfo?.name || 'Property',
      reminderLeadDays: 14,
      emailRemindersEnabled: true,
      smsRemindersEnabled: true,
      autoRemindersEnabled: true,
      recipientEmails: [...suggestedAdminRecipients.emails],
      recipientPhones: [...suggestedAdminRecipients.phones],
      items: createDefaultItems(),
    };
  };

  const activeSchedule = useMemo(() => {
    if (!selectedPropertyId) return null;
    return buildScheduleForProperty(selectedPropertyId);
  }, [selectedPropertyId, schedulesByProperty, selectableProperties, suggestedAdminRecipients]);

  // Portfolio-wide summary stats
  const portfolioSummary = useMemo(() => {
    let overdue = 0;
    let dueSoon = 0;
    let ok = 0;
    let unset = 0;
    const perPropertyCounts: Record<string, { overdue: number; dueSoon: number; ok: number; unset: number }> = {};

    selectableProperties.forEach((prop) => {
      const sched = schedulesByProperty[prop.id];
      const lead = sched?.reminderLeadDays ?? 14;
      const counts = { overdue: 0, dueSoon: 0, ok: 0, unset: 0 };
      MAINTENANCE_ITEMS.forEach((def) => {
        const rec = sched?.items?.[def.key] || {
          lastInstalledDate: '',
          intervalDays: def.defaultIntervalDays,
          notes: '',
          lastReminderSentAt: null,
          lastReminderForDate: null,
        };
        const st = computeItemStatus(rec, lead);
        if (st.status === 'overdue') {
          counts.overdue++;
          overdue++;
        } else if (st.status === 'due_soon') {
          counts.dueSoon++;
          dueSoon++;
        } else if (st.status === 'ok') {
          counts.ok++;
          ok++;
        } else {
          counts.unset++;
          unset++;
        }
      });
      perPropertyCounts[prop.id] = counts;
    });

    return { overdue, dueSoon, ok, unset, perPropertyCounts };
  }, [selectableProperties, schedulesByProperty]);

  useEffect(() => {
    if (onAlertCountChange) {
      onAlertCountChange(portfolioSummary.overdue + portfolioSummary.dueSoon);
    }
  }, [portfolioSummary.overdue, portfolioSummary.dueSoon, onAlertCountChange]);

  const updateActiveSchedule = (updater: (prev: PropertyMaintenanceSchedule) => PropertyMaintenanceSchedule) => {
    if (!selectedPropertyId) return;
    setSchedulesByProperty((prev) => {
      const current = prev[selectedPropertyId] || buildScheduleForProperty(selectedPropertyId);
      return {
        ...prev,
        [selectedPropertyId]: updater(current),
      };
    });
    setHasUnsavedChanges(true);
    setStatusMessage(null);
  };

  const handleUpdateItem = (
    itemKey: MaintenanceItemKey,
    patch: Partial<MaintenanceItemRecord>
  ) => {
    updateActiveSchedule((sched) => ({
      ...sched,
      items: {
        ...sched.items,
        [itemKey]: {
          ...sched.items[itemKey],
          ...patch,
        },
      },
    }));
  };

  const handleToggleRecipientEmail = (email: string) => {
    const clean = email.trim();
    if (!clean) return;
    updateActiveSchedule((sched) => {
      const exists = sched.recipientEmails.some((e) => e.toLowerCase() === clean.toLowerCase());
      return {
        ...sched,
        recipientEmails: exists
          ? sched.recipientEmails.filter((e) => e.toLowerCase() !== clean.toLowerCase())
          : [...sched.recipientEmails, clean],
      };
    });
  };

  const handleToggleRecipientPhone = (phone: string) => {
    const clean = phone.trim();
    if (!clean) return;
    updateActiveSchedule((sched) => {
      const exists = sched.recipientPhones.includes(clean);
      return {
        ...sched,
        recipientPhones: exists
          ? sched.recipientPhones.filter((p) => p !== clean)
          : [...sched.recipientPhones, clean],
      };
    });
  };

  const handleAddCustomEmail = () => {
    const clean = newEmailInput.trim();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setStatusMessage({ type: 'error', text: 'Please enter a valid admin email address.' });
      return;
    }
    updateActiveSchedule((sched) => {
      if (sched.recipientEmails.some((e) => e.toLowerCase() === clean.toLowerCase())) return sched;
      return { ...sched, recipientEmails: [...sched.recipientEmails, clean] };
    });
    setNewEmailInput('');
  };

  const handleAddCustomPhone = () => {
    const clean = newPhoneInput.trim();
    const digits = clean.replace(/\D/g, '');
    if (digits.length < 10) {
      setStatusMessage({ type: 'error', text: 'Please enter a valid 10-digit admin mobile number.' });
      return;
    }
    updateActiveSchedule((sched) => {
      if (sched.recipientPhones.includes(clean)) return sched;
      return { ...sched, recipientPhones: [...sched.recipientPhones, clean] };
    });
    setNewPhoneInput('');
  };

  const handleSaveSchedule = async (overrideSchedule?: PropertyMaintenanceSchedule) => {
    const target = overrideSchedule || activeSchedule;
    if (!target) return false;
    setSaving(true);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/maintenance-schedules/${encodeURIComponent(target.propertyId)}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          ...target,
          updatedBy: currentUser?.email || 'Admin',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to save maintenance schedule.');
      }
      setSchedulesByProperty((prev) => ({
        ...prev,
        [target.propertyId]: data.schedule,
      }));
      setHasUnsavedChanges(false);
      setStatusMessage({
        type: 'success',
        text: `Saved filter & battery install dates and reminder preferences for ${target.propertyName}.`,
      });
      return true;
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'Unable to save maintenance schedule right now.',
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSendPropertyReminder = async (singleItemKey?: MaintenanceItemKey) => {
    if (!activeSchedule) return;

    // Auto-save any pending edits before sending so server uses exact current dates/recipients
    if (hasUnsavedChanges) {
      const ok = await handleSaveSchedule(activeSchedule);
      if (!ok) return;
    }

    if (singleItemKey) {
      setSendingItemKey(singleItemKey);
    } else {
      setSendingReminder(true);
    }
    setStatusMessage(null);

    try {
      const res = await fetch('/api/maintenance-schedules/send-reminder', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          propertyId: activeSchedule.propertyId,
          propertyName: activeSchedule.propertyName,
          itemKeys: singleItemKey ? [singleItemKey] : undefined,
          includeAllConfigured: !singleItemKey,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to send maintenance reminder.');
      }
      if (data.schedule) {
        setSchedulesByProperty((prev) => ({
          ...prev,
          [activeSchedule.propertyId]: data.schedule,
        }));
      }
      setStatusMessage({
        type: 'success',
        text: data.message || 'Maintenance reminder sent to Admin recipients.',
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'Failed to send maintenance reminder.',
      });
    } finally {
      setSendingReminder(false);
      setSendingItemKey(null);
    }
  };

  const handleCheckAndSendAllDue = async () => {
    if (hasUnsavedChanges && activeSchedule) {
      const ok = await handleSaveSchedule(activeSchedule);
      if (!ok) return;
    }
    setSendingAllDue(true);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/maintenance-schedules/check-due', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ force: true }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to run due reminder check.');
      }
      await loadSchedules();
      setStatusMessage({
        type: data.remindersSent > 0 ? 'success' : 'info',
        text:
          data.message ||
          (data.remindersSent > 0
            ? `Dispatched ${data.remindersSent} maintenance reminder notification(s).`
            : 'All tracked filters & batteries across properties are up to date — no reminders currently due.'),
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'Failed to check due maintenance reminders.',
      });
    } finally {
      setSendingAllDue(false);
    }
  };

  const allEmailOptions = useMemo(() => {
    const set = new Set<string>([
      ...suggestedAdminRecipients.emails,
      ...(activeSchedule?.recipientEmails || []),
    ]);
    return Array.from(set);
  }, [suggestedAdminRecipients.emails, activeSchedule?.recipientEmails]);

  const allPhoneOptions = useMemo(() => {
    const set = new Set<string>([
      ...suggestedAdminRecipients.phones,
      ...(activeSchedule?.recipientPhones || []),
    ]);
    return Array.from(set);
  }, [suggestedAdminRecipients.phones, activeSchedule?.recipientPhones]);

  const activePropertyStats = useMemo(() => {
    if (!activeSchedule) return { overdue: 0, dueSoon: 0, ok: 0, unset: 0 };
    return (
      portfolioSummary.perPropertyCounts[activeSchedule.propertyId] || {
        overdue: 0,
        dueSoon: 0,
        ok: 0,
        unset: 5,
      }
    );
  }, [activeSchedule, portfolioSummary.perPropertyCounts]);

  return (
    <section
      id="admin-maintenance-tracker-section"
      className="bg-white rounded-3xl border border-slate-200 shadow-sm mt-8 overflow-hidden"
    >
      {/* Top Header */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-indigo-950 text-white px-6 py-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
            <Wrench size={22} className="text-amber-300" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-extrabold tracking-tight">
                Property Filters &amp; Batteries Maintenance Tracker
              </h2>
              {portfolioSummary.overdue > 0 && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-rose-500 text-white">
                  {portfolioSummary.overdue} Overdue
                </span>
              )}
              {portfolioSummary.dueSoon > 0 && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-amber-400 text-slate-950">
                  {portfolioSummary.dueSoon} Due Soon
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 mt-1 max-w-2xl">
              Track last installation dates for Refrigerator Filters, Kitchen Sink Water Filters, Air Conditioner Filters, SmartLock Batteries, and Smoke Alarm Batteries per property with automated Email &amp; Text (SMS) replacement reminders to Admins.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={loadSchedules}
            disabled={loadingSchedules}
            className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <RefreshCw size={14} className={cn(loadingSchedules && 'animate-spin')} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleCheckAndSendAllDue}
            disabled={sendingAllDue}
            className="px-3.5 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-60"
            title="Scan all properties and immediately email/text Admins for any overdue or due-soon filters and batteries"
          >
            {sendingAllDue ? <Loader2 size={14} className="animate-spin" /> : <BellRing size={14} />}
            Send All Due Reminders
          </button>
        </div>
      </div>

      <div className="p-6">
        {/* Property Selector Tabs */}
        <div className="mb-6">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2.5 flex items-center gap-1.5">
            <Building2 size={13} className="text-indigo-500" /> Select Property to Manage Maintenance Dates
          </p>
          <div className="flex flex-wrap gap-2">
            {selectableProperties.map((prop) => {
              const isSelected = prop.id === selectedPropertyId;
              const counts = portfolioSummary.perPropertyCounts[prop.id] || {
                overdue: 0,
                dueSoon: 0,
                ok: 0,
                unset: 5,
              };
              const alertCount = counts.overdue + counts.dueSoon;
              return (
                <button
                  key={prop.id}
                  type="button"
                  onClick={() => {
                    setSelectedPropertyId(prop.id);
                    setHasUnsavedChanges(false);
                    setStatusMessage(null);
                  }}
                  className={cn(
                    'px-3.5 py-2 rounded-xl border text-xs font-bold flex items-center gap-2 transition-all cursor-pointer',
                    isSelected
                      ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50'
                  )}
                >
                  <span>{prop.name}</span>
                  {prop.isTestProperty && (
                    <span
                      className={cn(
                        'text-[9px] uppercase font-black px-1.5 py-0.5 rounded',
                        isSelected ? 'bg-white/15 text-slate-200' : 'bg-slate-200 text-slate-600'
                      )}
                    >
                      Test
                    </span>
                  )}
                  {counts.overdue > 0 ? (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-rose-500 text-white">
                      {counts.overdue} overdue
                    </span>
                  ) : counts.dueSoon > 0 ? (
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-amber-400 text-slate-950">
                      {counts.dueSoon} due soon
                    </span>
                  ) : counts.ok === 5 ? (
                    <span
                      className={cn(
                        'px-1.5 py-0.5 rounded-full text-[10px] font-black',
                        isSelected ? 'bg-emerald-500/20 text-emerald-300' : 'bg-emerald-100 text-emerald-700'
                      )}
                    >
                      All Current
                    </span>
                  ) : alertCount === 0 && counts.ok > 0 ? (
                    <span
                      className={cn(
                        'text-[10px] font-semibold',
                        isSelected ? 'text-slate-300' : 'text-slate-400'
                      )}
                    >
                      {counts.ok}/5 set
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* Status Feedback Banner */}
        {statusMessage && (
          <div
            className={cn(
              'mb-5 p-3.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-3',
              statusMessage.type === 'success' && 'bg-emerald-50 border-emerald-200 text-emerald-800',
              statusMessage.type === 'error' && 'bg-rose-50 border-rose-200 text-rose-800',
              statusMessage.type === 'info' && 'bg-indigo-50 border-indigo-200 text-indigo-800'
            )}
          >
            <div className="flex items-center gap-2">
              {statusMessage.type === 'success' && <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />}
              {statusMessage.type === 'error' && <AlertTriangle size={16} className="shrink-0 text-rose-600" />}
              {statusMessage.type === 'info' && <Bell size={16} className="shrink-0 text-indigo-600" />}
              <span>{statusMessage.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="p-1 rounded hover:bg-black/5 cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {loadingSchedules && !activeSchedule ? (
          <div className="py-12 text-center text-slate-400 flex flex-col items-center gap-2">
            <Loader2 size={24} className="animate-spin text-indigo-500" />
            <span className="text-xs font-semibold">Loading property maintenance records...</span>
          </div>
        ) : activeSchedule ? (
          <>
            {/* Property Quick Health Summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">
              <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-100">
                <p className="text-[10px] font-bold uppercase text-rose-600">Overdue</p>
                <p className="text-xl font-black text-rose-700">{activePropertyStats.overdue}</p>
              </div>
              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-100">
                <p className="text-[10px] font-bold uppercase text-amber-700">Due Within {activeSchedule.reminderLeadDays}d</p>
                <p className="text-xl font-black text-amber-800">{activePropertyStats.dueSoon}</p>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-100">
                <p className="text-[10px] font-bold uppercase text-emerald-700">Current / Good</p>
                <p className="text-xl font-black text-emerald-800">{activePropertyStats.ok}</p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                <p className="text-[10px] font-bold uppercase text-slate-500">Not Yet Entered</p>
                <p className="text-xl font-black text-slate-700">{activePropertyStats.unset}</p>
              </div>
            </div>

            {/* 5 Tracked Filter & Battery Cards */}
            <div className="space-y-3 mb-6">
              {MAINTENANCE_ITEMS.map((def) => {
                const IconComp = def.icon;
                const record = activeSchedule.items[def.key] || {
                  lastInstalledDate: '',
                  intervalDays: def.defaultIntervalDays,
                  notes: '',
                  lastReminderSentAt: null,
                  lastReminderForDate: null,
                };
                const { status, nextDueDate, daysRemaining } = computeItemStatus(
                  record,
                  activeSchedule.reminderLeadDays
                );
                const isSendingThis = sendingItemKey === def.key;

                return (
                  <div
                    key={def.key}
                    className={cn(
                      'p-4 rounded-2xl border transition-colors',
                      status === 'overdue'
                        ? 'bg-rose-50/50 border-rose-200'
                        : status === 'due_soon'
                          ? 'bg-amber-50/50 border-amber-200'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                    )}
                  >
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                      {/* Item Name & Status Badge */}
                      <div className="lg:col-span-3 flex items-start gap-3">
                        <div
                          className={cn(
                            'w-10 h-10 rounded-xl border flex items-center justify-center shrink-0',
                            def.accentBg
                          )}
                        >
                          <IconComp size={18} className={def.accentText} />
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-extrabold text-sm text-slate-900 leading-tight">
                            {def.label}
                          </h3>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            {status === 'overdue' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-600 text-white">
                                <AlertTriangle size={10} />
                                Overdue by {Math.abs(daysRemaining || 0)}d
                              </span>
                            )}
                            {status === 'due_soon' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-400 text-slate-950">
                                <Clock size={10} />
                                {daysRemaining === 0 ? 'Due Today' : `Due in ${daysRemaining}d`}
                              </span>
                            )}
                            {status === 'ok' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                <CheckCircle2 size={10} />
                                Good · {daysRemaining}d left
                              </span>
                            )}
                            {status === 'unset' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500">
                                Date Not Set
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Last Installed Date */}
                      <div className="lg:col-span-3">
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                          Last Installed Date
                        </label>
                        <div className="flex items-center gap-1.5">
                          <div className="relative flex-1">
                            <input
                              type="date"
                              value={record.lastInstalledDate}
                              onChange={(e) =>
                                handleUpdateItem(def.key, {
                                  lastInstalledDate: e.target.value,
                                })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateItem(def.key, {
                                lastInstalledDate: getTodayDateString(),
                                lastReminderSentAt: null,
                                lastReminderForDate: null,
                              })
                            }
                            className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-indigo-100 hover:text-indigo-700 text-slate-700 text-[11px] font-bold transition-colors shrink-0 cursor-pointer"
                            title="Mark as replaced/installed today"
                          >
                            Today
                          </button>
                        </div>
                      </div>

                      {/* Replacement Cycle */}
                      <div className="lg:col-span-2">
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                          Replacement Cycle
                        </label>
                        <select
                          value={record.intervalDays}
                          onChange={(e) =>
                            handleUpdateItem(def.key, {
                              intervalDays: Number(e.target.value) || def.defaultIntervalDays,
                            })
                          }
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          {INTERVAL_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Next Replacement Due */}
                      <div className="lg:col-span-2">
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                          Next Replace Due
                        </label>
                        <div
                          className={cn(
                            'px-3 py-2 rounded-xl border text-xs font-extrabold flex items-center gap-1.5',
                            status === 'overdue'
                              ? 'bg-rose-100/80 border-rose-200 text-rose-800'
                              : status === 'due_soon'
                                ? 'bg-amber-100/80 border-amber-200 text-amber-900'
                                : status === 'ok'
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-slate-50 border-slate-200 text-slate-400'
                          )}
                        >
                          <Calendar size={12} className="shrink-0" />
                          <span>{nextDueDate ? formatReadableDate(nextDueDate) : 'Enter install date'}</span>
                        </div>
                      </div>

                      {/* Quick Remind Action */}
                      <div className="lg:col-span-2 flex flex-col items-stretch lg:items-end justify-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleSendPropertyReminder(def.key)}
                          disabled={!record.lastInstalledDate || isSendingThis || sendingReminder}
                          className={cn(
                            'px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
                            status === 'overdue' || status === 'due_soon'
                              ? 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                          )}
                          title="Send an Email & Text reminder to Admins for this item now"
                        >
                          {isSendingThis ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Send size={13} />
                          )}
                          Remind Now
                        </button>
                        {record.lastReminderSentAt && (
                          <span className="text-[10px] text-slate-400 font-medium text-right">
                            Last sent:{' '}
                            {new Date(record.lastReminderSentAt).toLocaleDateString('en-US', {
                              month: 'short',
                              day: 'numeric',
                            })}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Optional Filter/Battery Size or Model Note */}
                    <div className="mt-3 pt-3 border-t border-slate-200/70 flex flex-col sm:flex-row sm:items-center gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0">
                        Model / Size Note:
                      </span>
                      <input
                        type="text"
                        value={record.notes || ''}
                        onChange={(e) => handleUpdateItem(def.key, { notes: e.target.value })}
                        placeholder={def.placeholderNote}
                        maxLength={240}
                        className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white/90 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Admin Email & Text (SMS) Reminder Configuration */}
            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-4 mb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                    <Bell size={16} className="text-indigo-600" />
                    Admin Email &amp; Text Reminder Settings — {activeSchedule.propertyName}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Choose when and how Admins receive replacement reminders for this property.
                  </p>
                </div>

                {/* Delivery Channels & Lead Time */}
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer bg-white px-3 py-1.5 rounded-lg border border-slate-200">
                    <input
                      type="checkbox"
                      checked={activeSchedule.emailRemindersEnabled}
                      onChange={(e) =>
                        updateActiveSchedule((s) => ({ ...s, emailRemindersEnabled: e.target.checked }))
                      }
                      className="rounded text-indigo-600 focus:ring-indigo-500"
                    />
                    <Mail size={13} className="text-indigo-600" /> Email
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer bg-white px-3 py-1.5 rounded-lg border border-slate-200">
                    <input
                      type="checkbox"
                      checked={activeSchedule.smsRemindersEnabled}
                      onChange={(e) =>
                        updateActiveSchedule((s) => ({ ...s, smsRemindersEnabled: e.target.checked }))
                      }
                      className="rounded text-indigo-600 focus:ring-indigo-500"
                    />
                    <MessageSquare size={13} className="text-emerald-600" /> Text (SMS)
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer bg-white px-3 py-1.5 rounded-lg border border-slate-200">
                    <input
                      type="checkbox"
                      checked={activeSchedule.autoRemindersEnabled}
                      onChange={(e) =>
                        updateActiveSchedule((s) => ({ ...s, autoRemindersEnabled: e.target.checked }))
                      }
                      className="rounded text-indigo-600 focus:ring-indigo-500"
                    />
                    Auto-Remind
                  </label>
                  <select
                    value={activeSchedule.reminderLeadDays}
                    onChange={(e) =>
                      updateActiveSchedule((s) => ({
                        ...s,
                        reminderLeadDays: Number(e.target.value) || 14,
                      }))
                    }
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    title="How many days before the replacement due date to notify Admins"
                  >
                    {LEAD_DAYS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Admin Email Recipients */}
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
                    <Mail size={12} className="text-indigo-500" /> Admin Email Recipients (
                    {activeSchedule.recipientEmails.length} selected)
                  </label>
                  <div className="flex flex-wrap gap-1.5 mb-2.5">
                    {allEmailOptions.map((email) => {
                      const checked = activeSchedule.recipientEmails.some(
                        (e) => e.toLowerCase() === email.toLowerCase()
                      );
                      return (
                        <button
                          key={email}
                          type="button"
                          onClick={() => handleToggleRecipientEmail(email)}
                          className={cn(
                            'px-2.5 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer',
                            checked
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'
                          )}
                        >
                          {checked && <Check size={11} />}
                          <span>{email}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="email"
                      value={newEmailInput}
                      onChange={(e) => setNewEmailInput(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddCustomEmail())}
                      placeholder="Add another admin email..."
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomEmail}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Plus size={13} /> Add
                    </button>
                  </div>
                </div>

                {/* Admin SMS Phone Recipients */}
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
                    <MessageSquare size={12} className="text-emerald-600" /> Admin Text (SMS) Numbers (
                    {activeSchedule.recipientPhones.length} selected)
                  </label>
                  <div className="flex flex-wrap gap-1.5 mb-2.5">
                    {allPhoneOptions.map((phone) => {
                      const checked = activeSchedule.recipientPhones.includes(phone);
                      return (
                        <button
                          key={phone}
                          type="button"
                          onClick={() => handleToggleRecipientPhone(phone)}
                          className={cn(
                            'px-2.5 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer',
                            checked
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'
                          )}
                        >
                          {checked && <Check size={11} />}
                          <span>{phone}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="tel"
                      value={newPhoneInput}
                      onChange={(e) => setNewPhoneInput(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddCustomPhone())}
                      placeholder="Add another admin mobile (e.g., 404-555-0199)..."
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomPhone}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Plus size={13} /> Add
                    </button>
                  </div>
                </div>
              </div>

              {/* Save & Send Action Row */}
              <div className="mt-5 pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-[11px] text-slate-500">
                  {hasUnsavedChanges ? (
                    <span className="font-bold text-amber-700">
                      You have unsaved changes for {activeSchedule.propertyName}.
                    </span>
                  ) : activeSchedule.updatedAt ? (
                    <span>
                      Last saved:{' '}
                      <strong className="text-slate-700">
                        {new Date(activeSchedule.updatedAt).toLocaleString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </strong>
                    </span>
                  ) : (
                    <span>Enter installation dates above and click Save Maintenance Schedule.</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleSendPropertyReminder()}
                    disabled={sendingReminder || saving}
                    className="px-4 py-2.5 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-extrabold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                    title="Send an Email & Text status/replacement reminder for this property now"
                  >
                    {sendingReminder ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Send size={14} />
                    )}
                    Send Email / Text Reminder Now
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSaveSchedule()}
                    disabled={saving}
                    className={cn(
                      'px-5 py-2.5 rounded-xl text-xs font-extrabold flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer disabled:opacity-50',
                      hasUnsavedChanges
                        ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                        : 'bg-slate-900 hover:bg-slate-800 text-white'
                    )}
                  >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                    {saving ? 'Saving...' : 'Save Maintenance Schedule'}
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
};
