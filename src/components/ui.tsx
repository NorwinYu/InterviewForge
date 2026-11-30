import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Info, X } from 'lucide-react'
import { __t } from '../i18n'

/** Translate plain-string children passed through expression containers. */
function trNode(node: ReactNode): ReactNode {
  if (typeof node === 'string') return __t(node)
  if (Array.isArray(node)) return node.map((n) => (typeof n === 'string' ? __t(n) : n))
  return node
}

export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(' ')
}

/* ---------------- Button ---------------- */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'outline' | 'ghost' | 'subtle' | 'danger'
  size?: 'sm' | 'md' | 'lg'
  icon?: ReactNode
  trailing?: ReactNode
  block?: boolean
  loading?: boolean
}

export function Button({
  variant = 'subtle',
  size = 'md',
  icon,
  trailing,
  block,
  loading,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      className={cn(
        'btn',
        `btn-${variant}`,
        size === 'sm' && 'btn-sm',
        size === 'lg' && 'btn-lg',
        block && 'btn-block',
        loading && 'is-loading',
        className,
      )}
      {...rest}
    >
      {icon}
      {trNode(children)}
      {trailing}
    </button>
  )
}

export function IconButton({
  children,
  label,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button className={cn('icon-btn', className)} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  )
}

/* ---------------- Chip / dot ---------------- */

export function Chip({
  tone = 'neutral',
  dot,
  children,
  className,
  ...rest
}: {
  tone?: 'neutral' | 'brass' | 'ok' | 'warn' | 'bad' | 'info' | 'violet'
  dot?: boolean
  children: ReactNode
  className?: string
} & ButtonHTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={cn('chip', tone !== 'neutral' && tone, className)} {...rest}>
      {dot && <span className="dot" />}
      {trNode(children)}
    </span>
  )
}

export function StatusDot({ tone = 'idle' }: { tone?: 'ok' | 'warn' | 'bad' | 'idle' }) {
  return <span className={cn('status-dot', tone)} />
}

/* ---------------- Segmented ---------------- */

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = 'md',
  full,
  className,
}: {
  options: { value: T; label: ReactNode; title?: string }[]
  value: T
  onChange: (v: T) => void
  size?: 'sm' | 'md'
  full?: boolean
  className?: string
}) {
  return (
    <div className={cn('seg', size === 'sm' && 'sm', full && 'full', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          className={cn('seg-item', value === o.value && 'active')}
          onClick={() => onChange(o.value)}
        >
          {typeof o.label === 'string' ? __t(o.label) : o.label}
        </button>
      ))}
    </div>
  )
}

/* ---------------- Toggle ---------------- */

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={cn('toggle', on && 'on')}
      onClick={() => onChange(!on)}
    />
  )
}

/* ---------------- Select ---------------- */

export interface SelectOption {
  value: string
  label: string
  meta?: string
  hint?: string
  disabled?: boolean
}

export function Select({
  value,
  options,
  onChange,
  width,
  ariaLabel,
}: {
  value: string
  options: SelectOption[]
  onChange: (v: string) => void
  width?: number | string
  ariaLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const [rect, setRect] = useState<{ left: number; top: number; width: number } | null>(null)
  const ref = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value) ?? options[0]

  const openMenu = () => {
    const r = ref.current?.getBoundingClientRect()
    if (r) {
      const w = Math.max(r.width, 240)
      setRect({ left: Math.min(r.left, window.innerWidth - w - 12), top: r.bottom + 5, width: w })
    }
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (
        !ref.current?.contains(e.target as Node) &&
        !menuRef.current?.contains(e.target as Node)
      ) {
        setOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const close = () => setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  return (
    <div className="select" style={{ width }}>
      <button
        ref={ref}
        type="button"
        aria-label={ariaLabel ?? '选择'}
        aria-expanded={open}
        className={cn('select-trigger', open && 'open')}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <span className="select-value">{__t(current?.label ?? '')}</span>
        <ChevronDown className="chev" />
      </button>
      {open &&
        rect &&
        createPortal(
          <div
            ref={menuRef}
            className="menu"
            style={{ position: 'fixed', left: rect.left, top: rect.top, width: rect.width }}
          >
            {options.map((o) => (
              <button
                key={o.value}
                type="button"
                disabled={o.disabled}
                className={cn('menu-item', o.value === value && 'active')}
                style={o.disabled ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
                onClick={() => {
                  if (o.disabled) return
                  onChange(o.value)
                  setOpen(false)
                }}
              >
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block' }}>{__t(o.label)}</span>
                  {o.hint && (
                    <span style={{ display: 'block', fontSize: 9.5, color: 'var(--ink-4)', marginTop: 1 }}>
                      {__t(o.hint)}
                    </span>
                  )}
                </span>
                {o.meta && <span className="menu-meta">{__t(o.meta)}</span>}
                {o.value === value && <Check className="check" size={13} />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  )
}

/* ---------------- Modal / Drawer ---------------- */

/**
 * Keep keyboard focus inside a dialog and give it back on close.
 *
 * Without this, Tab walks into the page behind the modal and closing leaves focus on
 * <body>, which is disorienting for keyboard and screen-reader users.
 */
function useFocusTrap(active: boolean, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!active) return
    const previous = document.activeElement as HTMLElement | null
    const node = ref.current
    const focusable = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.offsetParent !== null || el === document.activeElement)
    // Move focus in on the next frame so the dialog is mounted and laid out.
    const raf = requestAnimationFrame(() => {
      const first = focusable()[0]
      ;(first ?? node)?.focus?.()
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const items = focusable()
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      const current = document.activeElement as HTMLElement | null
      if (e.shiftKey && (current === first || !node?.contains(current))) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && current === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('keydown', onKey, true)
      // Return focus to whatever opened the dialog.
      if (previous && document.contains(previous)) previous.focus?.()
    }
  }, [active, ref])
}

function useEscape(onClose: () => void, active: boolean) {
  useEffect(() => {
    if (!active) return
    const fn = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', fn)
    return () => document.removeEventListener('keydown', fn)
  }, [onClose, active])
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 'default',
  className,
}: {
  open: boolean
  onClose: () => void
  title?: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
  width?: 'default' | 'wide' | 'narrow'
  className?: string
}) {
  useEscape(onClose, open)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(open, dialogRef)
  if (!open) return null
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={cn('modal', width === 'wide' && 'wide', width === 'narrow' && 'narrow', className)}
        role="dialog"
        aria-modal="true"
      >
        {(title || subtitle) && (
          <div className="modal-head">
            <div>
              {title && <h3>{typeof title === 'string' ? __t(title) : title}</h3>}
              {subtitle && <div className="modal-sub">{typeof subtitle === 'string' ? __t(subtitle) : subtitle}</div>}
            </div>
            <IconButton label="关闭" onClick={onClose}>
              <X />
            </IconButton>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  wide,
}: {
  open: boolean
  onClose: () => void
  title?: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  useEscape(onClose, open)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(open, dialogRef)
  if (!open) return null
  return createPortal(
    <>
      <div className="drawer-overlay" onClick={onClose} />
      <div ref={dialogRef} tabIndex={-1} className={cn('drawer', wide && 'wide')} role="dialog" aria-modal="true">
        <div className="drawer-head">
          <div>
            {title && <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 21, fontWeight: 500 }}>{typeof title === 'string' ? __t(title) : title}</h3>}
            {subtitle && <div style={{ marginTop: 4, fontSize: 11.5, color: 'var(--ink-2)' }}>{typeof subtitle === 'string' ? __t(subtitle) : subtitle}</div>}
          </div>
          <IconButton label="关闭" onClick={onClose}>
            <X />
          </IconButton>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-foot">{footer}</div>}
      </div>
    </>,
    document.body,
  )
}

/* ---------------- Tabs ---------------- */

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  className,
}: {
  items: { key: T; label: ReactNode; count?: number; icon?: ReactNode }[]
  value: T
  onChange: (v: T) => void
  className?: string
}) {
  return (
    <div className={cn('tabs', className)}>
      {items.map((t) => (
        <button
          key={t.key}
          type="button"
          className={cn('tab', value === t.key && 'active')}
          onClick={() => onChange(t.key)}
        >
          {t.icon}
          {typeof t.label === 'string' ? __t(t.label) : t.label}
          {t.count !== undefined && <span className="count">{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

/* ---------------- Progress ---------------- */

export function Progress({
  value,
  tone,
  size,
  className,
}: {
  value: number
  tone?: 'ok' | 'info'
  size?: 'sm' | 'lg'
  className?: string
}) {
  return (
    <div className={cn('progress', size, className)}>
      <div className={cn('progress-bar', tone)} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  )
}

/* ---------------- Field ---------------- */

export function Field({
  label,
  hint,
  children,
  style,
}: {
  label?: ReactNode
  hint?: ReactNode
  children: ReactNode
  style?: CSSProperties
}) {
  return (
    <div className="field" style={style}>
      {label && <div className="field-label">{label}</div>}
      {children}
      {hint && <div className="field-hint">{hint}</div>}
    </div>
  )
}

/* ---------------- Callout ---------------- */

export function Callout({
  tone,
  children,
  icon,
  style,
}: {
  tone?: 'warn' | 'info'
  children: ReactNode
  icon?: ReactNode
  style?: CSSProperties
}) {
  return (
    <div className={cn('callout', tone)} style={style}>
      {icon ?? <Info size={14} />}
      <div>{children}</div>
    </div>
  )
}

/* ---------------- Checkbox ---------------- */

export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: ReactNode
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 9,
        textAlign: 'left',
        width: '100%',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <span className={cn('checkbox', checked && 'on')}>{checked && <Check />}</span>
      <span style={{ fontSize: 11.5, color: 'var(--ink-2)' }}>{trNode(label)}</span>
    </button>
  )
}

/* ---------------- Toast ---------------- */

interface ToastItem {
  id: number
  title: string
  desc?: string
  tone?: 'default' | 'ok'
}

const ToastCtx = createContext<(t: Omit<ToastItem, 'id'>) => void>(() => {})

export function useToast() {
  return useContext(ToastCtx)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const idRef = useRef(0)
  const push = useCallback((t: Omit<ToastItem, 'id'>) => {
    idRef.current += 1
    const id = idRef.current
    setItems((prev) => [...prev, { ...t, id }])
    window.setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== id)), 3800)
  }, [])
  const value = useMemo(() => push, [push])
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="toast-stack">
        {items.map((t) => (
          <div key={t.id} className={cn('toast', t.tone)}>
            {t.tone === 'ok' ? <Check /> : <Info />}
            <div>
              <div className="toast-title">{__t(t.title)}</div>
              {t.desc && <div className="toast-desc">{__t(t.desc)}</div>}
            </div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}

/* ---------------- misc ---------------- */

export function Kbd({ children }: { children: ReactNode }) {
  return <span className="kbd">{children}</span>
}

export function Stat({
  value,
  label,
  unit,
  delta,
  deltaDown,
}: {
  value: ReactNode
  label: string
  unit?: string
  delta?: string
  deltaDown?: boolean
}) {
  return (
    <div className="stat">
      <div className="stat-value">
        {value}
        {unit && <span className="unit">{unit}</span>}
      </div>
      <div className="stat-label">{label}</div>
      {delta && <div className={cn('stat-delta', deltaDown && 'down')}>{__t(delta)}</div>}
    </div>
  )
}

export function SectionHead({
  title,
  link,
  onLink,
  right,
}: {
  title: ReactNode
  link?: string
  onLink?: () => void
  right?: ReactNode
}) {
  return (
    <div className="section-head">
      <h2>{title}</h2>
      {right}
      {link && (
        <button className="section-link" onClick={onLink}>
          {link}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>
      )}
    </div>
  )
}

export function Avatar({
  name,
  tone,
  size,
}: {
  name: string
  tone?: 'brass'
  size?: 'sm' | 'lg'
}) {
  return (
    <span className={cn('avatar', tone, size === 'sm' && 'sm', size === 'lg' && 'lg')}>
      {name.slice(0, 1)}
    </span>
  )
}
