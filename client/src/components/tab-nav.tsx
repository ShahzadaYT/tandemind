import { NavLink } from 'react-router-dom'

/** Page-level tabs as plain links: each tab is its own URL, so back, reload and bookmarks work. */
export function TabNav({ label, tabs }: { label: string; tabs: { to: string; label: string }[] }) {
  return (
    <nav aria-label={label} className="mb-5 flex overflow-x-auto [scrollbar-width:none] shadow-[inset_0_-1px_0_var(--border)] sm:gap-1">
      {tabs.map(t => (
        <NavLink
          key={t.to} to={t.to}
          className={({ isActive }) => `shrink-0 whitespace-nowrap border-b-2 px-2 py-2 text-sm outline-none pointer-coarse:py-3 sm:px-3 transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none ${isActive ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
        >
          {t.label}
        </NavLink>
      ))}
    </nav>
  )
}
