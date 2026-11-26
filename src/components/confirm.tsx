import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Modal } from './ui'
import { __t } from '../i18n'

interface ConfirmOptions {
  title: string
  desc?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>

const Ctx = createContext<ConfirmFn | null>(null)

/**
 * In-app confirmation. `window.confirm` blocks the event loop, ignores the app theme and
 * always renders its buttons in the OS language — inconsistent with every other dialog.
 */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((ok: boolean) => void) | null>(null)

  const confirm = useCallback<ConfirmFn>(
    (next) =>
      new Promise<boolean>((resolve) => {
        // A second call while one is open resolves the previous one as cancelled.
        resolver.current?.(false)
        resolver.current = resolve
        setOpts(next)
      }),
    [],
  )

  const close = (ok: boolean) => {
    resolver.current?.(ok)
    resolver.current = null
    setOpts(null)
  }

  const value = useMemo(() => confirm, [confirm])
  return (
    <Ctx.Provider value={value}>
      {children}
      <Modal
        open={Boolean(opts)}
        onClose={() => close(false)}
        title={opts ? __t(opts.title) : ''}
        subtitle={opts?.desc ? __t(opts.desc) : undefined}
        width="narrow"
        footer={
          <>
            <Button variant="ghost" onClick={() => close(false)}>
              {__t(opts?.cancelLabel ?? '取消')}
            </Button>
            <Button variant={opts?.danger ? 'danger' : 'primary'} onClick={() => close(true)}>
              {__t(opts?.confirmLabel ?? '确认')}
            </Button>
          </>
        }
      >
        <div className="tiny" style={{ color: 'var(--ink-3)', lineHeight: 1.7 }}>
          {__t('此操作会立即生效。')}
        </div>
      </Modal>
    </Ctx.Provider>
  )
}

export function useConfirm(): ConfirmFn {
  const fn = useContext(Ctx)
  if (fn) return fn
  // Outside the provider (should not happen) fall back to the browser dialog so nothing
  // silently skips its confirmation.
  return (opts) => Promise.resolve(window.confirm(`${opts.title}${opts.desc ? `\n\n${opts.desc}` : ''}`))
}
