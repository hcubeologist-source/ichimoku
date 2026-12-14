import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ');

export function Card({ children, className, ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return (
    <section {...rest} className={cx('rounded-xl border border-line bg-surface p-4 sm:p-5', className)}>
      {children}
    </section>
  );
}

export function SectionTitle({ children, aside, sub }: { children: ReactNode; aside?: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold tracking-tight">{children}</h2>
        {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
      </div>
      {aside && <div className="text-xs text-muted">{aside}</div>}
    </div>
  );
}

/** Page title row: title, one line of context, actions on the right. */
export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export type Tone = 'bull' | 'bear' | 'warn' | 'muted' | 'accent';
const TONE: Record<Tone, string> = {
  bull: 'border-bull/35 bg-bull/10 text-bull',
  bear: 'border-bear/35 bg-bear/10 text-bear',
  warn: 'border-warn/35 bg-warn/10 text-warn',
  muted: 'border-line bg-surface2 text-muted',
  accent: 'border-accent/35 bg-accent/10 text-accent',
};
/** Never colour alone: chips always carry words. */
export function Chip({ tone = 'muted', children, title, className }: { tone?: Tone; children: ReactNode; title?: string; className?: string }) {
  return (
    <span title={title} className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-semibold leading-4', TONE[tone], className)}>
      {children}
    </span>
  );
}

/** Small coloured dot + label: status at a glance in dense tables. */
export function Dot({ tone, children }: { tone: Tone; children: ReactNode }) {
  const c = { bull: 'bg-bull', bear: 'bg-bear', warn: 'bg-warn', muted: 'bg-muted', accent: 'bg-accent' }[tone];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium">
      <span aria-hidden className={cx('size-1.5 rounded-full', c)} />
      {children}
    </span>
  );
}

export function Stat({ label, value, sub, tone, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: 'bull' | 'bear' | 'warn'; className?: string }) {
  return (
    <div className={cx('min-w-0', className)}>
      <div className="label">{label}</div>
      <div className={cx('num mt-0.5 truncate text-lg font-semibold tracking-tight sm:mt-1 sm:text-xl', tone === 'bull' && 'text-bull', tone === 'bear' && 'text-bear', tone === 'warn' && 'text-warn')}>{value}</div>
      {sub && <div className="num mt-0.5 text-[11px] leading-snug text-muted sm:truncate sm:text-xs">{sub}</div>}
    </div>
  );
}

/** A row of KPI tiles separated by hairlines. */
export function StatStrip({ children, cols = 4 }: { children: ReactNode; cols?: 2 | 3 | 4 | 5 | 6 }) {
  const c = { 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-3', 4: 'sm:grid-cols-4', 5: 'sm:grid-cols-3 lg:grid-cols-5', 6: 'sm:grid-cols-3 lg:grid-cols-6' }[cols];
  return <div className={cx('grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line', c, '[&>*]:bg-surface [&>*]:px-3 [&>*]:py-3 sm:[&>*]:px-4 sm:[&>*]:py-3.5')}>{children}</div>;
}

export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cx('skeleton', className)} />;

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line px-6 py-10 text-center">
      <p className="font-semibold">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-xl text-sm text-muted">{children}</div>}
      {action && <div className="mt-4 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

type Variant = 'ghost' | 'solid' | 'primary' | 'danger' | 'quiet';
const VARIANT: Record<Variant, string> = {
  ghost: 'border border-line bg-surface hover:bg-surface2',
  solid: 'bg-fg text-bg hover:opacity-90',
  primary: 'bg-accent text-white hover:brightness-110',
  danger: 'border border-bear/40 text-bear hover:bg-bear/10',
  quiet: 'text-muted hover:bg-surface2 hover:text-fg',
};
export function Button({ children, onClick, variant = 'ghost', size = 'md', className, ...rest }: { children: ReactNode; onClick?: () => void; variant?: Variant; size?: 'sm' | 'md' } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...rest}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'min-h-8 px-2.5 text-xs' : 'min-h-10 px-3.5 text-sm',
        VARIANT[variant],
        className,
      )}
    >
      {children}
    </button>
  );
}

export const inputCls = 'num min-h-10 w-full rounded-lg border border-line bg-surface2 px-3 text-sm outline-none transition placeholder:text-muted/70 focus:border-accent';

export function Field({ label, hint, error, children, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block min-w-0', className)}>
      <span className="text-xs font-semibold text-muted">{label}</span>
      <div className="mt-1">{children}</div>
      {error ? <span className="mt-1 block text-xs text-bear">{error}</span> : hint ? <span className="mt-1 block text-xs text-muted">{hint}</span> : null}
    </label>
  );
}

/** Segmented control (tabs that change one value). */
export function Tabs<T extends string>({ value, options, onChange, className }: { value: T; options: readonly { id: T; label: ReactNode; count?: number }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cx('flex max-w-full gap-x-0.5 overflow-x-auto border-b border-line [scrollbar-width:none] sm:gap-x-1', className)}>
      {options.map((o) => (
        <button key={o.id} type="button" role="tab" aria-selected={value === o.id} onClick={() => onChange(o.id)}
          className={cx('-mb-px shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2 text-sm sm:px-3 font-semibold transition-colors', value === o.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg')}>
          {o.label}
          {o.count != null && <span className="num ml-1.5 hidden rounded bg-surface2 px-1.5 py-px text-[11px] font-medium text-muted min-[420px]:inline">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Modal dialog: bottom sheet on phones, centred card on larger screens. Escape and backdrop close it. */
export function Modal({ title, sub, onClose, children, footer, wide }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Parents pass a fresh onClose on every render. Keeping it in a ref means this effect runs once, when the dialog
  // opens; re-running it on each keystroke moved focus back to the first field, so nothing could be typed.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    document.addEventListener('keydown', k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) el.querySelector<HTMLElement>('input,select,textarea,button')?.focus();
    return () => {
      document.removeEventListener('keydown', k);
      document.body.style.overflow = prev;
    };
  }, []);
  return createPortal(
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-end bg-black/60 backdrop-blur-[2px] sm:items-center sm:justify-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={cx('flex max-h-[92vh] w-full flex-col rounded-t-xl border border-line bg-surface shadow-2xl sm:rounded-xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-md')}>
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold">{title}</h3>
            {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface2 hover:text-fg">{Icons.x}</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Inline notice: info, warning or error, with words (never colour alone). */
export function Notice({ tone = 'accent', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <div role={tone === 'bear' ? 'alert' : undefined} className={cx('rounded-lg border px-3 py-2 text-sm', TONE[tone], '!font-normal', className)}><span className="text-fg">{children}</span></div>;
}

const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const I = (d: ReactNode, s = 18) => <svg viewBox="0 0 24 24" width={s} height={s} aria-hidden {...P}>{d}</svg>;
export const Icons = {
  desk: I(<><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></>),
  scanner: I(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>),
  search: I(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>, 16),
  fno: I(<><path d="M4 17l5-5 4 4 7-8" /><path d="M15 8h5v5" /></>),
  portfolio: I(<><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></>),
  paper: I(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>),
  watch: I(<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z" />),
  alerts: I(<><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>),
  people: I(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6" /></>),
  settings: I(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3 1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8 1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></>),
  news: I(<><path d="M4 5h13v14H6a2 2 0 0 1-2-2V5Z" /><path d="M17 9h3v8a2 2 0 0 1-2 2" /><path d="M8 9h5M8 13h5M8 17h3" /></>),
  sun: I(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>),
  moon: I(<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />),
  star: I(<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z" />, 16),
  starFilled: <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden fill="currentColor" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z" /></svg>,
  plus: I(<path d="M12 5v14M5 12h14" />, 16),
  upload: I(<><path d="M12 15V4M7 9l5-5 5 5" /><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></>, 16),
  download: I(<><path d="M12 4v11M7 10l5 5 5-5" /><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></>, 16),
  trash: I(<><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13M9 7V4h6v3" /></>, 16),
  edit: I(<><path d="M4 20h4L19 9l-4-4L4 16v4Z" /><path d="m13.5 6.5 4 4" /></>, 16),
  x: I(<path d="M6 6l12 12M18 6 6 18" />, 16),
  check: I(<path d="m5 12 5 5 9-10" />, 16),
  chevron: I(<path d="m9 6 6 6-6 6" />, 16),
  back: I(<path d="m15 6-6 6 6 6" />, 16),
  logout: I(<><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 16l-4-4 4-4M6 12h10" /></>, 16),
  user: I(<><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>, 16),
  eye: I(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>, 16),
  copy: I(<><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></>, 16),
  plug: I(<><path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8Z" /><path d="M12 16v5" /></>),
  warn: I(<><path d="M12 3 2 20h20L12 3Z" /><path d="M12 10v4M12 17h.01" /></>, 16),
  info: I(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>, 16),
  menu: I(<path d="M4 7h16M4 12h16M4 17h16" />),
  close: I(<path d="M6 6l12 12M18 6L6 18" />),
  lock: I(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>, 16),
};
