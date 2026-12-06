import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Clock,
  LogOut,
  Settings,
  CheckCircle2,
  X,
  ShieldAlert,
  RotateCcw,
} from 'lucide-react';
import {
  useAuth,
  DEFAULT_INACTIVITY_TIMEOUT_MINUTES,
  MIN_INACTIVITY_TIMEOUT_MINUTES,
  MAX_INACTIVITY_TIMEOUT_MINUTES,
} from '../contexts/AuthContext';
import { signOut } from '../lib/firebase';
import { cn } from '../lib/utils';

const WARNING_DURATION_SECONDS = 120; // 2 minutes notice before automatic logoff
const ACTIVITY_THROTTLE_MS = 1000;
const AUTO_LOGOFF_BANNER_KEY = 'realcal_auto_logged_off_notice';
const PRESET_MINUTES = [1, 5, 10, 15, 30, 60];

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const InactivityGuard: React.FC = () => {
  const {
    user,
    isUserSettingsOpen,
    closeUserSettings,
    updateInactivityTimeout,
  } = useAuth();
  const navigate = useNavigate();

  // Inactivity warning notice state
  const [showWarning, setShowWarning] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(WARNING_DURATION_SECONDS);
  const [loggingOut, setLoggingOut] = useState(false);

  // Post-auto-logoff notification banner
  const [autoLogoffBanner, setAutoLogoffBanner] = useState<{
    timeoutMinutes: number;
    loggedOffAt: number;
  } | null>(() => {
    try {
      const raw = sessionStorage.getItem(AUTO_LOGOFF_BANNER_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });

  // User Settings modal form state
  const [minutesInput, setMinutesInput] = useState<string>(
    String(user?.inactivityTimeoutMinutes || DEFAULT_INACTIVITY_TIMEOUT_MINUTES)
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const lastActivityRef = useRef<number>(Date.now());
  const lastRecordedActivityRef = useRef<number>(0);
  const warningDeadlineRef = useRef<number | null>(null);
  const showWarningRef = useRef<boolean>(false);
  const loggingOutRef = useRef<boolean>(false);
  const okButtonRef = useRef<HTMLButtonElement | null>(null);

  const timeoutMinutes = Math.max(
    MIN_INACTIVITY_TIMEOUT_MINUTES,
    Math.min(
      MAX_INACTIVITY_TIMEOUT_MINUTES,
      Number(user?.inactivityTimeoutMinutes) || DEFAULT_INACTIVITY_TIMEOUT_MINUTES
    )
  );

  // Keep Settings input synced when modal opens or user setting updates
  useEffect(() => {
    if (user?.inactivityTimeoutMinutes) {
      setMinutesInput(String(user.inactivityTimeoutMinutes));
    }
  }, [user?.inactivityTimeoutMinutes, isUserSettingsOpen]);

  useEffect(() => {
    if (isUserSettingsOpen) {
      setSettingsFeedback(null);
    }
  }, [isUserSettingsOpen]);

  // Clear auto-logoff banner once user logs back in
  useEffect(() => {
    if (user && autoLogoffBanner) {
      setAutoLogoffBanner(null);
      try {
        sessionStorage.removeItem(AUTO_LOGOFF_BANNER_KEY);
      } catch {}
    }
  }, [user, autoLogoffBanner]);

  const dismissAutoLogoffBanner = () => {
    setAutoLogoffBanner(null);
    try {
      sessionStorage.removeItem(AUTO_LOGOFF_BANNER_KEY);
    } catch {}
  };

  const getActivityStorageKey = useCallback(
    (uid: string) => `realcal_last_activity_${uid}`,
    []
  );

  const resetInactivityTimer = useCallback(
    (broadcast = true) => {
      const now = Date.now();
      lastActivityRef.current = now;
      lastRecordedActivityRef.current = now;
      warningDeadlineRef.current = null;
      showWarningRef.current = false;
      setShowWarning(false);
      setSecondsRemaining(WARNING_DURATION_SECONDS);

      if (broadcast && user?.uid) {
        try {
          localStorage.setItem(getActivityStorageKey(user.uid), String(now));
        } catch {}
      }
    },
    [user?.uid, getActivityStorageKey]
  );

  const triggerWarningNotice = useCallback(() => {
    if (showWarningRef.current || loggingOutRef.current) return;
    const deadline = Date.now() + WARNING_DURATION_SECONDS * 1000;
    warningDeadlineRef.current = deadline;
    showWarningRef.current = true;
    setSecondsRemaining(WARNING_DURATION_SECONDS);
    setShowWarning(true);
  }, []);

  const executeAutoLogoff = useCallback(
    async (isAutomatic: boolean) => {
      if (loggingOutRef.current) return;
      loggingOutRef.current = true;
      setLoggingOut(true);

      if (isAutomatic) {
        const noticeData = { timeoutMinutes, loggedOffAt: Date.now() };
        try {
          sessionStorage.setItem(AUTO_LOGOFF_BANNER_KEY, JSON.stringify(noticeData));
        } catch {}
        setAutoLogoffBanner(noticeData);
      }

      if (user?.uid) {
        try {
          localStorage.removeItem(getActivityStorageKey(user.uid));
        } catch {}
      }

      try {
        await signOut();
      } catch (err) {
        console.error('[InactivityGuard] Error during automatic logoff:', err);
      } finally {
        warningDeadlineRef.current = null;
        showWarningRef.current = false;
        loggingOutRef.current = false;
        setShowWarning(false);
        setLoggingOut(false);
        closeUserSettings();
        navigate('/', { replace: true });
      }
    },
    [timeoutMinutes, user?.uid, getActivityStorageKey, closeUserSettings, navigate]
  );

  // Focus the "OK" button whenever the logoff warning modal opens
  useEffect(() => {
    if (showWarning) {
      const t = window.setTimeout(() => {
        okButtonRef.current?.focus();
      }, 50);
      return () => window.clearTimeout(t);
    }
  }, [showWarning]);

  // Core inactivity & 2-minute countdown monitor
  useEffect(() => {
    if (!user?.uid) {
      showWarningRef.current = false;
      warningDeadlineRef.current = null;
      setShowWarning(false);
      setSecondsRemaining(WARNING_DURATION_SECONDS);
      return;
    }

    const storageKey = getActivityStorageKey(user.uid);
    const now = Date.now();
    lastActivityRef.current = now;
    lastRecordedActivityRef.current = now;
    try {
      localStorage.setItem(storageKey, String(now));
    } catch {}

    const handleUserActivity = () => {
      // Once the 2-minute Logoff Notice is displayed, require explicit click on "OK"
      // so an accidental mouse nudge does not silently hide the warning.
      if (showWarningRef.current || loggingOutRef.current) return;

      const ts = Date.now();
      if (ts - lastRecordedActivityRef.current < ACTIVITY_THROTTLE_MS) return;

      lastActivityRef.current = ts;
      lastRecordedActivityRef.current = ts;
      try {
        localStorage.setItem(storageKey, String(ts));
      } catch {}
    };

    // Sync activity across multiple open browser tabs
    const handleStorageSync = (event: StorageEvent) => {
      if (event.key !== storageKey || !event.newValue) return;
      const syncedTs = Number(event.newValue);
      if (Number.isFinite(syncedTs) && syncedTs > lastActivityRef.current) {
        lastActivityRef.current = syncedTs;
        lastRecordedActivityRef.current = syncedTs;
        if (showWarningRef.current) {
          warningDeadlineRef.current = null;
          showWarningRef.current = false;
          setShowWarning(false);
          setSecondsRemaining(WARNING_DURATION_SECONDS);
        }
      }
    };

    const activityEvents: (keyof WindowEventMap)[] = [
      'mousemove',
      'mousedown',
      'keydown',
      'scroll',
      'touchstart',
      'click',
      'wheel',
      'pointerdown',
    ];

    activityEvents.forEach((evt) =>
      window.addEventListener(evt, handleUserActivity, { passive: true })
    );
    window.addEventListener('storage', handleStorageSync);

    const checkInterval = window.setInterval(() => {
      if (loggingOutRef.current) return;
      const currentTs = Date.now();

      if (!showWarningRef.current) {
        const inactivityLimitMs = timeoutMinutes * 60 * 1000;
        const idleElapsedMs = currentTs - lastActivityRef.current;
        if (idleElapsedMs >= inactivityLimitMs) {
          const deadline = currentTs + WARNING_DURATION_SECONDS * 1000;
          warningDeadlineRef.current = deadline;
          showWarningRef.current = true;
          setSecondsRemaining(WARNING_DURATION_SECONDS);
          setShowWarning(true);
        }
      } else if (warningDeadlineRef.current !== null) {
        const remainingSecs = Math.max(
          0,
          Math.ceil((warningDeadlineRef.current - currentTs) / 1000)
        );
        setSecondsRemaining(remainingSecs);
        if (remainingSecs <= 0) {
          void executeAutoLogoff(true);
        }
      }
    }, 1000);

    return () => {
      activityEvents.forEach((evt) =>
        window.removeEventListener(evt, handleUserActivity)
      );
      window.removeEventListener('storage', handleStorageSync);
      window.clearInterval(checkInterval);
    };
  }, [user?.uid, timeoutMinutes, getActivityStorageKey, executeAutoLogoff]);

  const handleSaveUserSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsFeedback(null);
    const parsed = Math.round(Number(minutesInput));
    if (
      !Number.isFinite(parsed) ||
      parsed < MIN_INACTIVITY_TIMEOUT_MINUTES ||
      parsed > MAX_INACTIVITY_TIMEOUT_MINUTES
    ) {
      setSettingsFeedback({
        type: 'error',
        text: `Please enter a whole number between ${MIN_INACTIVITY_TIMEOUT_MINUTES} and ${MAX_INACTIVITY_TIMEOUT_MINUTES} minutes.`,
      });
      return;
    }

    setSavingSettings(true);
    try {
      const savedMinutes = await updateInactivityTimeout(parsed);
      resetInactivityTimer(true);
      setMinutesInput(String(savedMinutes));
      setSettingsFeedback({
        type: 'success',
        text: `Saved! Your inactivity timer is now set to ${savedMinutes} minute${savedMinutes === 1 ? '' : 's'} (with a 2-minute logoff notice before signing out).`,
      });
    } catch (err: any) {
      setSettingsFeedback({
        type: 'error',
        text: err?.message || 'Unable to save settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const progressPercent = Math.max(
    0,
    Math.min(100, (secondsRemaining / WARNING_DURATION_SECONDS) * 100)
  );

  return (
    <>
      {/* Post-Auto-Logoff Informational Banner (when logged out due to inactivity) */}
      {!user && autoLogoffBanner && (
        <div
          role="alert"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[180] w-[calc(100%-2rem)] max-w-xl bg-amber-50 border border-amber-300 text-amber-950 rounded-2xl shadow-xl px-4 py-3.5 flex items-start justify-between gap-3 font-sans"
        >
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-100 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0 mt-0.5">
              <ShieldAlert size={18} />
            </div>
            <div className="text-xs sm:text-sm leading-snug">
              <p className="font-extrabold text-amber-950">
                Logged Off Due to Inactivity
              </p>
              <p className="text-amber-800 mt-0.5">
                You were automatically logged off after {autoLogoffBanner.timeoutMinutes} minute
                {autoLogoffBanner.timeoutMinutes === 1 ? '' : 's'} of inactivity and no response to the 2-minute logoff notice. Please sign in again to continue.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismissAutoLogoffBanner}
            className="p-1.5 rounded-lg text-amber-700 hover:bg-amber-200/60 transition-colors cursor-pointer shrink-0"
            aria-label="Dismiss logoff notice"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* User Settings Modal (Configure Inactivity Auto-Logoff Minutes) */}
      {user && isUserSettingsOpen && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-slate-900/55 backdrop-blur-sm font-sans">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md border border-slate-200 overflow-hidden">
            <div className="bg-[#0b192c] text-white px-6 py-4 flex items-center justify-between border-b-2 border-[#c9a86a]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center text-[#e2c285]">
                  <Settings size={18} />
                </div>
                <div>
                  <h2 className="text-base font-extrabold tracking-tight">User Settings</h2>
                  <p className="text-[11px] text-slate-300 truncate max-w-[230px]">
                    {user.displayName} &bull; {user.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeUserSettings}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                aria-label="Close user settings"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveUserSettings} className="p-6 space-y-5">
              <div>
                <label
                  htmlFor="user-inactivity-timeout-input"
                  className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-700 mb-2"
                >
                  <Clock size={14} className="text-indigo-600" />
                  Inactivity Auto-Logoff Timer (Minutes)
                </label>
                <div className="flex items-center gap-2.5">
                  <input
                    id="user-inactivity-timeout-input"
                    type="number"
                    min={MIN_INACTIVITY_TIMEOUT_MINUTES}
                    max={MAX_INACTIVITY_TIMEOUT_MINUTES}
                    step={1}
                    required
                    value={minutesInput}
                    onChange={(e) => setMinutesInput(e.target.value)}
                    className="w-28 px-3.5 py-2.5 rounded-xl border-2 border-indigo-200 focus:border-indigo-500 bg-indigo-50/30 text-base font-black text-slate-900 text-center focus:outline-none"
                  />
                  <span className="text-sm font-bold text-slate-600">minutes of inactivity</span>
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap gap-1.5 mt-3">
                  {PRESET_MINUTES.map((preset) => {
                    const isSelected = Number(minutesInput) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setMinutesInput(String(preset))}
                        className={cn(
                          'px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer',
                          isSelected
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300 hover:text-indigo-700'
                        )}
                      >
                        {preset} min
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-3.5 rounded-2xl bg-amber-50/80 border border-amber-200 text-xs text-amber-950 leading-relaxed space-y-1">
                <p className="font-extrabold flex items-center gap-1.5">
                  <AlertTriangle size={14} className="text-amber-600 shrink-0" />
                  2-Minute Pre-Logoff Notice Enabled
                </p>
                <p className="text-amber-900">
                  After{' '}
                  <strong>
                    {Number(minutesInput) > 0 ? Math.round(Number(minutesInput)) : timeoutMinutes}{' '}
                    minute{Math.round(Number(minutesInput)) === 1 ? '' : 's'}
                  </strong>{' '}
                  of inactivity, a logoff notice will appear giving you <strong>2 minutes</strong>{' '}
                  to click <strong>OK</strong> and reset the timer before you are automatically
                  logged off and any unsaved activity is lost.
                </p>
              </div>

              {settingsFeedback && (
                <div
                  className={cn(
                    'px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-start gap-2',
                    settingsFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  )}
                >
                  {settingsFeedback.type === 'success' ? (
                    <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-emerald-600" />
                  ) : (
                    <AlertTriangle size={15} className="shrink-0 mt-0.5 text-rose-600" />
                  )}
                  <span>{settingsFeedback.text}</span>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    closeUserSettings();
                    triggerWarningNotice();
                  }}
                  className="text-xs font-bold text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
                >
                  Preview 2-Min Notice
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={closeUserSettings}
                    className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {savingSettings ? 'Saving...' : 'Save Settings'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 2-Minute Inactivity Logoff Notice Modal */}
      {user && showWarning && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="inactivity-logoff-notice-title"
          className="fixed inset-0 z-[220] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm font-sans"
        >
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md border-2 border-amber-300 overflow-hidden">
            {/* Warning Banner */}
            <div className="bg-gradient-to-r from-amber-600 to-rose-600 text-white px-6 py-4 flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                <AlertTriangle size={24} className="text-white" />
              </div>
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-amber-100">
                  Session Inactivity Warning
                </p>
                <h2
                  id="inactivity-logoff-notice-title"
                  className="text-lg font-extrabold tracking-tight"
                >
                  Automatic Logoff Notice
                </h2>
              </div>
            </div>

            {/* Countdown & Message Body */}
            <div className="p-6 space-y-5">
              <div className="flex flex-col items-center justify-center py-4 px-5 rounded-2xl bg-rose-50 border border-rose-200">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-rose-700">
                  Automatic Logoff In
                </span>
                <span className="text-4xl font-black font-mono tracking-tight text-rose-700 mt-1">
                  {formatCountdown(secondsRemaining)}
                </span>
                <div className="w-full h-2 bg-rose-200/80 rounded-full overflow-hidden mt-3">
                  <div
                    className="h-full bg-gradient-to-r from-amber-500 to-rose-600 transition-all duration-1000 ease-linear"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>

              <div className="space-y-2.5 text-sm text-slate-700 leading-relaxed">
                <p>
                  You have been inactive for{' '}
                  <strong className="text-slate-900">
                    {timeoutMinutes} minute{timeoutMinutes === 1 ? '' : 's'}
                  </strong>
                  .
                </p>
                <p className="font-semibold text-slate-900">
                  If you do not interact with the App within{' '}
                  <span className="text-rose-700 font-extrabold">2 minutes</span>, the App will
                  automatically log you off and{' '}
                  <span className="text-rose-700 font-extrabold underline decoration-rose-300">
                    all unsaved activity will be lost when logged off
                  </span>
                  .
                </p>
                <p className="text-xs text-slate-600">
                  Click <strong>OK</strong> below to reset the inactivity timer and continue your
                  session.
                </p>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => void executeAutoLogoff(false)}
                  disabled={loggingOut}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-rose-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <LogOut size={14} />
                  {loggingOut ? 'Logging Off...' : 'Log Off Now'}
                </button>
                <button
                  ref={okButtonRef}
                  type="button"
                  onClick={() => resetInactivityTimer(true)}
                  disabled={loggingOut}
                  className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-extrabold shadow-md shadow-indigo-200 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw size={15} />
                  OK
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
