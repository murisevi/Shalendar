import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { api, type HealthStatusResponse } from '../lib/api';
import { useI18n } from '../lib/i18n';

export function StorageWarningBanner({ className = '' }: { className?: string }) {
  const { t } = useI18n();
  const [health, setHealth] = useState<HealthStatusResponse | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getHealth()
      .then((res) => {
        if (!cancelled) setHealth(res);
      })
      .catch(() => {
        // Non-blocking health check: silently ignore transient errors
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const shouldWarn =
    !dismissed &&
    health !== null &&
    health.persistentStorage === false &&
    (import.meta.env.PROD || health.driver === 'sqlite');

  if (!shouldWarn) return null;

  return (
    <div
      role="status"
      data-testid="storage-warning-banner"
      className={`flex items-center justify-between gap-2.5 rounded-2xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/40 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200 shadow-2xs ${className}`}
    >
      <span className="inline-flex items-center gap-2 font-medium leading-snug">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>{t.storageWarning.temporaryBanner}</span>
      </span>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label={t.storageWarning.dismissAria}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-amber-700/80 hover:bg-amber-200/60 dark:text-amber-300 dark:hover:bg-amber-900/50 transition cursor-pointer"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
