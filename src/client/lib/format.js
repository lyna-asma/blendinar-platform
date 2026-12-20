const dzdFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

export function formatDzd(dinars, fallbackCentimes = null) {
  let value = dinars;
  if (value === undefined || value === null) {
    if (fallbackCentimes !== null && fallbackCentimes !== undefined) {
      value = Math.trunc(Number(fallbackCentimes) / 100);
    } else {
      value = 0;
    }
  }
  return `${dzdFormatter.format(Math.trunc(Number(value) || 0))} DZD`;
}

export function formatExactCentimesHint(centimes) {
  const num = Number(centimes || 0);
  if (!Number.isFinite(num) || num % 100 === 0) return null;
  const dinars = Math.trunc(num / 100);
  const rem = Math.abs(num % 100).toString().padStart(2, '0');
  return `${dzdFormatter.format(dinars)}.${rem} DZD exact`;
}

export function formatDateTime(value) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatExpiryCountdown(expiresAt) {
  if (!expiresAt) return '—';
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (Number.isNaN(ms)) return '—';
  if (ms <= 0) return 'Expired';
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return `${days}d ${remHours}h left`;
  }
  return `${hours}h ${minutes}m left`;
}
