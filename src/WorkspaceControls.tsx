import { useEffect, useId, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Icon } from './Icon'

type MenuItem = { label: string; danger?: boolean; disabled?: boolean } & (
  { to: string } | { action: () => void }
)

export function MoreMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  function options() {
    return Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])
  }
  function open(last = false) {
    const popup = menu.current
    const anchor = trigger.current
    if (!popup || !anchor) return
    if (popup.matches(':popover-open')) { popup.hidePopover(); return }
    popup.showPopover()
    const rect = anchor.getBoundingClientRect()
    const { offsetWidth, offsetHeight } = popup
    popup.style.left = `${Math.max(8, Math.min(innerWidth - offsetWidth - 8, rect.right - offsetWidth))}px`
    popup.style.top = `${Math.max(8, rect.bottom + offsetHeight + 12 > innerHeight ? rect.top - offsetHeight - 5 : rect.bottom + 5)}px`
    const list = options()
    list[last ? list.length - 1 : 0]?.focus()
  }
  function choose(item: MenuItem) {
    menu.current?.hidePopover()
    trigger.current?.focus()
    if ('action' in item) item.action()
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const list = options()
    const current = list.indexOf(document.activeElement as HTMLElement)
    const destinations: Record<string, number> = { ArrowDown: (current + 1) % list.length, ArrowUp: (current + list.length - 1) % list.length, Home: 0, End: list.length - 1 }
    if (event.key === 'Tab') { menu.current?.hidePopover(); trigger.current?.focus(); return }
    if (event.key === 'Escape') {
      event.preventDefault()
      menu.current?.hidePopover()
      trigger.current?.focus()
    } else if (event.key in destinations) {
      event.preventDefault()
      list[destinations[event.key]]?.focus()
    }
  }

  useEffect(() => {
    function dismiss(event: Event) {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return
      menu.current?.hidePopover()
    }
    window.addEventListener('resize', dismiss)
    window.addEventListener('scroll', dismiss, { capture: true })
    return () => {
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('scroll', dismiss, { capture: true })
    }
  }, [])

  return <div className="workspace-more">
    <button type="button" ref={trigger} className="icon-button" aria-label={label} aria-haspopup="menu" aria-controls={id}
      popoverTarget={id} onClick={event => { event.preventDefault(); open() }} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open(event.key === 'ArrowUp') }
      }}><Icon name="more" size={20} /></button>
    <div id={id} ref={menu} popover="auto" className="workspace-menu" role="menu" aria-label={label} onKeyDown={keys}>
      {items.map(item => <div key={item.label} role="none" className={item.danger ? 'workspace-menu-danger' : undefined}>
        {'to' in item
          ? <Link role="menuitem" tabIndex={-1} to={item.to} onClick={() => choose(item)}>{item.label}</Link>
          : <button type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} onClick={() => choose(item)}>{item.label}</button>}
      </div>)}
    </div>
  </div>
}

export function WorkspaceDialog({ title, subject, busy, error, confirm, danger, disabled, onCancel, onSubmit, children }: {
  title: string; subject?: string; busy: boolean; error: string; confirm: string; danger?: boolean; disabled?: boolean
  onCancel: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void; children?: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const node = dialog.current
    const previous = document.activeElement
    node?.showModal()
    return () => {
      node?.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])
  return <dialog ref={dialog} className="workspace-dialog" aria-labelledby={id} onCancel={event => {
    event.preventDefault()
    if (!busy) onCancel()
  }}>
    <form onSubmit={onSubmit} aria-busy={busy}>
      <header><h2 id={id}>{title}</h2>{subject && <p>{subject}</p>}</header>
      {children}
      {error && <p role="alert" className="error-message">{error}</p>}
      <footer>
        <button type="button" className="secondary-button" disabled={busy} onClick={onCancel}>取消</button>
        <button className={`primary-button${danger ? ' workspace-delete' : ''}`} disabled={busy || disabled}>{busy ? '处理中…' : confirm}</button>
      </footer>
    </form>
  </dialog>
}
