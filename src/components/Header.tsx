import type { AppUser } from '../types.ts';

export type NavTab = 'events' | 'tickets' | 'concurrency' | 'organizer';

interface HeaderProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  user: AppUser | null;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: 'events', label: 'Events' },
  { id: 'tickets', label: 'My Tickets' },
  { id: 'concurrency', label: 'Concurrency Lab' },
  { id: 'organizer', label: 'Organizer' },
];

export function Header({
  activeTab,
  onNavigate,
  user,
  authLoading,
  onSignIn,
  onSignOut,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 bg-[#F7F7F5]/95 backdrop-blur-sm border-b border-[#E4E4E0]">
      <div className="max-w-[1280px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => onNavigate('events')}
          className="font-display text-xl font-bold tracking-tight text-[#111214] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#D9381E]"
        >
          SeatRush
        </button>

        <nav
          aria-label="Primary navigation"
          className="flex items-center gap-6 overflow-x-auto"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`relative py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#D9381E] ${
                  isActive
                    ? 'text-[#111214]'
                    : 'text-[#5C5E63] hover:text-[#111214]'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[13px] h-[2px] bg-[#D9381E]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          {authLoading ? (
            <span className="text-xs text-[#5C5E63] whitespace-nowrap">Checking session</span>
          ) : user ? (
            <button
              type="button"
              onClick={onSignOut}
              title={`Signed in as ${user.email}`}
              className="px-4 py-2 text-xs font-medium text-[#111214] bg-white border border-[#D4D4CE] rounded-md hover:bg-[#EFEFEB] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D9381E]"
            >
              Sign out ({user.email.split('@')[0]})
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#111214] rounded-md hover:bg-[#2A2C30] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D9381E]"
            >
              Sign in with Google
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
