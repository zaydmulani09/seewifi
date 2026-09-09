let timer = 0;

export function toast(msg: string, ms = 2600): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => { el.hidden = true; }, ms);
}

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function fmtSig(n: number, digits = 2): string {
  if (!Number.isFinite(n) || n === 0) return '0';
  const mag = Math.floor(Math.log10(Math.abs(n)));
  const scale = Math.pow(10, Math.max(0, mag - digits + 1));
  return (Math.round(n / scale) * scale).toLocaleString('en-US');
}

export function quality(dbm: number): { label: string; bars: number } {
  if (dbm >= -55) return { label: 'excellent', bars: 4 };
  if (dbm >= -67) return { label: 'good', bars: 3 };
  if (dbm >= -75) return { label: 'fair', bars: 2 };
  if (dbm >= -85) return { label: 'weak', bars: 1 };
  return { label: 'dead', bars: 0 };
}
