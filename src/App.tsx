import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, authFetch, logOut, signInWithGoogle } from './lib/firebase.ts';
import type { AppUser, EventSummary, TicketPass } from './types.ts';
import { Header, type NavTab } from './components/Header.tsx';
import { EventCatalog } from './components/EventCatalog.tsx';
import { SeatMapView } from './components/SeatMapView.tsx';
import { MyTicketsView } from './components/MyTicketsView.tsx';
import { ConcurrencyLabView } from './components/ConcurrencyLabView.tsx';
import { OrganizerDashboardView } from './components/OrganizerDashboardView.tsx';
import { TicketPassModal } from './components/TicketPassModal.tsx';

function getInitialEventIdFromUrl(): number | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('event');
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('events');
  const [selectedEventId, setSelectedEventId] = useState<number | null>(() =>
    getInitialEventIdFromUrl(),
  );

  const [user, setUser] = useState<AppUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [openTicket, setOpenTicket] = useState<TicketPass | null>(null);

  const fetchEvents = useCallback(async () => {
    try {
      const res = await fetch('/api/events');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load events.');
      setEvents(data.events ?? []);
      setEventsError(null);
    } catch (err) {
      setEventsError(err instanceof Error ? err.message : 'Could not load events.');
    } finally {
      setEventsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUser(null);
        setAuthLoading(false);
        return;
      }
      try {
        const res = await authFetch('/api/me');
        const data = await res.json();
        if (res.ok && data.user) {
          setUser(data.user);
        } else {
          setUser({
            id: 0,
            uid: fbUser.uid,
            email: fbUser.email ?? '',
            displayName: fbUser.displayName,
            role: 'customer',
          });
        }
      } catch {
        setUser(null);
      } finally {
        setAuthLoading(false);
      }
    });
    return () => unsubscribe();
  }, []);

  const syncUrlEventParam = (eventId: number | null) => {
    const url = new URL(window.location.href);
    if (eventId) {
      url.searchParams.set('event', String(eventId));
    } else {
      url.searchParams.delete('event');
    }
    window.history.replaceState({}, '', url.toString());
  };

  const handleSelectEvent = (eventId: number) => {
    setSelectedEventId(eventId);
    setActiveTab('events');
    syncUrlEventParam(eventId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigate = (tab: NavTab) => {
    setActiveTab(tab);
    if (tab !== 'events') {
      setSelectedEventId(null);
      syncUrlEventParam(null);
    } else if (selectedEventId !== null) {
      setSelectedEventId(null);
      syncUrlEventParam(null);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Sign-in was cancelled or blocked.';
      setAuthError(message);
    }
  };

  const handleSignOut = async () => {
    await logOut();
    setUser(null);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F7F5] text-[#111214]">
      <Header
        activeTab={activeTab}
        onNavigate={handleNavigate}
        user={user}
        authLoading={authLoading}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />

      {authError && (
        <div className="max-w-[1280px] mx-auto w-full px-6 pt-4">
          <div className="bg-[#FEF2F2] border border-[#DC2626]/30 text-[#991B1B] rounded-md px-4 py-2.5 text-xs flex items-center justify-between">
            <span>{authError}</span>
            <button
              type="button"
              onClick={() => setAuthError(null)}
              className="underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="flex-1">
        {activeTab === 'events' && selectedEventId !== null ? (
          <SeatMapView
            eventId={selectedEventId}
            user={user}
            onBack={() => {
              setSelectedEventId(null);
              syncUrlEventParam(null);
              fetchEvents();
            }}
            onRequireSignIn={handleSignIn}
            onOpenTicket={setOpenTicket}
            onBookingCompleted={fetchEvents}
          />
        ) : activeTab === 'events' ? (
          <EventCatalog
            events={events}
            loading={eventsLoading}
            error={eventsError}
            onSelectEvent={handleSelectEvent}
            onOpenConcurrencyLab={() => handleNavigate('concurrency')}
          />
        ) : activeTab === 'tickets' ? (
          <MyTicketsView
            user={user}
            onSignIn={handleSignIn}
            onResumeEvent={handleSelectEvent}
            onOpenTicket={setOpenTicket}
          />
        ) : activeTab === 'concurrency' ? (
          <ConcurrencyLabView
            events={events}
            user={user}
            onRequireSignIn={handleSignIn}
            onInspectSeatMap={handleSelectEvent}
          />
        ) : (
          <OrganizerDashboardView
            user={user}
            onSignIn={handleSignIn}
            onPricingChanged={fetchEvents}
          />
        )}
      </main>

      <footer className="border-t border-[#E4E4E0] mt-16">
        <div className="max-w-[1280px] mx-auto px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#6B6D72]">
          <span>© 2027 SeatRush Box Office</span>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => handleNavigate('events')}
              className="hover:text-[#111214] cursor-pointer"
            >
              Events
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('concurrency')}
              className="hover:text-[#111214] cursor-pointer"
            >
              500-User Concurrency Proof
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('organizer')}
              className="hover:text-[#111214] cursor-pointer"
            >
              Organizer Dashboard
            </button>
          </div>
        </div>
      </footer>

      {openTicket && (
        <TicketPassModal ticket={openTicket} onClose={() => setOpenTicket(null)} />
      )}
    </div>
  );
}
