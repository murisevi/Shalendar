// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShalendarDB } from '../server/db.js';
import { createApp } from '../server/app.js';
import { computeDaySummaries } from '../shared/dates.js';
import { I18nProvider } from '../src/lib/i18n.js';
import { saveAdminToken, saveParticipantId, saveParticipantToken } from '../src/lib/storage.js';
import { HomePage } from '../src/components/HomePage.js';
import { PlanView } from '../src/components/PlanView.js';
import { InteractiveCalendar } from '../src/components/InteractiveCalendar.js';
import { PlanSettingsModal } from '../src/components/PlanSettingsModal.js';
import { DayInspector } from '../src/components/DayInspector.js';
import { ShareModal } from '../src/components/ShareModal.js';

vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,AA==' } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  constructor(public readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener() {}
  close() {
    this.closed = true;
  }
}

let container: HTMLDivElement;
let root: Root;

async function render(node: ReactElement) {
  await act(async () => root.render(<I18nProvider>{node}</I18nProvider>));
}
// I18nProvider reads the stored language only on mount, so switching language needs a fresh root.
async function remount() {
  await act(async () => root.unmount());
  root = createRoot(container);
}
async function click(element: Element) {
  await act(async () =>
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  );
}
async function enter(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function settle(predicate: () => boolean, attempts = 80) {
  for (let i = 0; i < attempts; i++) {
    if (predicate()) return;
    await act(async () => new Promise((r) => setTimeout(r, 15)));
  }
  expect(predicate()).toBe(true);
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('shalendar:lang', 'es');
  localStorage.setItem('shalendar:plan-intro-seen', '1');
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Oleada 3B UI flows', () => {
  it('P1: PlanView renders separate (date, slot) voting cards, votes & confirms a specific meal slot, and displays it in banner & ShareModal', async () => {
    const db = new ShalendarDB(':memory:');
    try {
      const created = db.createPlan({
        title: 'Quedada Sábado',
        organizerName: 'Ana',
        granularity: 'meals',
        enabledSlots: ['lunch', 'dinner'],
        startMonth: '2099-12',
        endMonth: '2099-12',
        retentionPolicy: 'persistent',
      });
      const carlos = db.addOrGetParticipant(created.plan.id, { name: 'Carlos' });

      // Both lunch & dinner have activity on Dec 19, 2099
      db.setAvailabilityBatch(created.plan.id, created.participant.id, [
        { date: '2099-12-19', slot: 'lunch', status: 'yes' },
        { date: '2099-12-19', slot: 'dinner', status: 'yes' },
      ]);
      db.setAvailabilityBatch(created.plan.id, carlos.participant.id, [
        { date: '2099-12-19', slot: 'dinner', status: 'yes' },
      ]);

      saveParticipantId(created.plan.slug, created.participant.id);
      saveParticipantToken(created.plan.slug, created.participantToken);
      saveAdminToken(created.plan.slug, created.adminToken);

      const app = createApp(db);
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => app.request(url, init));

      await render(
        <PlanView
          slug={created.plan.slug}
          onGoHome={() => {}}
          theme="light"
          onToggleTheme={() => {}}
        />
      );
      await settle(() => container.querySelector('[data-candidate-key="2099-12-19:dinner"]') !== null);

      const dinnerCard = container.querySelector('[data-candidate-key="2099-12-19:dinner"]')!;
      const lunchCard = container.querySelector('[data-candidate-key="2099-12-19:lunch"]')!;
      expect(dinnerCard.textContent).toContain('Cena');
      expect(lunchCard.textContent).toContain('Comida');

      // Vote specifically for dinner
      const voteDinnerBtn = Array.from(dinnerCard.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Votar')
      )!;
      await click(voteDinnerBtn);
      await settle(() =>
        db.getPlanSnapshotBySlug(created.plan.slug)!.votes.some(
          (v) => v.date === '2099-12-19' && v.slot === 'dinner'
        )
      );

      // Confirm specifically the dinner candidate
      const confirmBtn = Array.from(dinnerCard.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Confirmar')
      )!;
      await click(confirmBtn);
      const confirmSubmit = Array.from(dinnerCard.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Fijar fecha')
      )!;
      await click(confirmSubmit);

      await settle(
        () => db.getPlanSnapshotBySlug(created.plan.slug)!.plan.confirmedSlot === 'dinner'
      );

      // Confirmed banner shows the confirmed meal slot
      expect(container.textContent).toContain('¡Fecha definitiva confirmada!');
      expect(container.textContent).toContain('Cena');

      // ShareModal WhatsApp preview includes confirmed slot
      const snap = db.getPlanSnapshotBySlug(created.plan.slug)!;
      await render(
        <ShareModal
          open
          onClose={() => {}}
          plan={snap.plan}
          participants={snap.participants}
          availabilities={snap.availabilities}
          votes={snap.votes}
          rsvps={snap.rsvps}
          topDates={[]}
          hasSession
        />
      );
      expect(container.textContent).toContain('Cena');
    } finally {
      db.close();
    }
  });

  it('P1: DayInspector votes for the currently inspected slot on meals plans', async () => {
    const db = new ShalendarDB(':memory:');
    try {
      const created = db.createPlan({
        title: 'Cena',
        organizerName: 'Ana',
        granularity: 'meals',
        enabledSlots: ['lunch', 'dinner'],
      });
      const onToggleVote = vi.fn();
      const summary = computeDaySummaries({
        participants: [created.participant],
        availabilities: [
          {
            participantId: created.participant.id,
            date: '2099-12-19',
            slot: 'lunch',
            status: 'yes',
            note: '',
            updatedAt: '',
          },
        ],
        votes: [],
        pollOptions: [],
        granularity: 'meals',
        enabledSlots: ['lunch', 'dinner'],
      }).get('2099-12-19')!;

      await render(
        <DayInspector
          date="2099-12-19"
          summary={summary}
          participants={[created.participant]}
          me={created.participant}
          granularity="meals"
          enabledSlots={['lunch', 'dinner']}
          preferredSlot="dinner"
          holidayCountry="ES"
          requiredParticipantIds={[]}
          myStatus="yes"
          myNote=""
          mySlotAvailabilityMap={new Map()}
          hasVoted={false}
          myVotedKeys={new Set()}
          votingOpen={true}
          comments={[]}
          onSetMyStatus={() => {}}
          onSetMyDayStatus={() => {}}
          onSaveMyNote={() => {}}
          onToggleVote={onToggleVote}
          onAddComment={() => {}}
          onRequireIdentity={() => {}}
        />
      );

      const voteBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Votar Cena')
      )!;
      expect(voteBtn).toBeTruthy();
      await click(voteBtn);
      expect(onToggleVote).toHaveBeenCalledWith('2099-12-19', 'dinner');
    } finally {
      db.close();
    }
  });

  it('Q4: PlanView shows response progress (1/3 han marcado días) and copies 1-tap pending WhatsApp reminder', async () => {
    const db = new ShalendarDB(':memory:');
    try {
      const created = db.createPlan({
        title: 'Escapada Pirineos',
        organizerName: 'Ana',
        startMonth: '2099-12',
        endMonth: '2099-12',
        retentionPolicy: 'persistent',
      });
      db.addOrGetParticipant(created.plan.id, { name: 'Luis' });
      db.addOrGetParticipant(created.plan.id, { name: 'Sofía' });
      db.setAvailabilityBatch(created.plan.id, created.participant.id, [
        { date: '2099-12-19', status: 'yes' },
      ]);

      saveParticipantId(created.plan.slug, created.participant.id);
      saveParticipantToken(created.plan.slug, created.participantToken);

      const writeText = vi.fn(async () => {});
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });

      const app = createApp(db);
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => app.request(url, init));

      await render(
        <PlanView
          slug={created.plan.slug}
          onGoHome={() => {}}
          theme="light"
          onToggleTheme={() => {}}
        />
      );
      await settle(() => container.querySelector('[data-testid="response-progress"]') !== null);

      const progressEl = container.querySelector('[data-testid="response-progress"]')!;
      expect(progressEl.textContent).toContain('1/3 han marcado días');
      expect(progressEl.textContent).toContain('Luis');
      expect(progressEl.textContent).toContain('Sofía');

      const bar = progressEl.querySelector('[role="progressbar"]')!;
      expect(bar.getAttribute('aria-valuenow')).toBe('1');
      expect(bar.getAttribute('aria-valuemax')).toBe('3');

      const remindBtn = container.querySelector('[data-testid="remind-pending-btn"]')!;
      await click(remindBtn);
      expect(writeText).toHaveBeenCalledTimes(1);
      const copiedText = (writeText.mock.calls[0] as unknown as [string])[0];
      expect(copiedText).toContain('Luis');
      expect(copiedText).toContain('Sofía');
      expect(copiedText).toContain('Escapada Pirineos');
      expect(container.textContent).toContain('Recordatorio copiado');
    } finally {
      db.close();
    }
  });

  it('Q5: InteractiveCalendar displays activity dots for earlier, later, and quick months', async () => {
    const participants = [
      {
        id: 'p1',
        planId: 'pl',
        name: 'Ana',
        avatarColor: '#0D9488',
        avatarEmoji: '🦊',
        isOrganizer: true,
        createdAt: '',
      },
    ];
    const summaries = computeDaySummaries({
      participants,
      availabilities: [
        { participantId: 'p1', date: '2026-10-15', slot: 'all', status: 'yes', note: '', updatedAt: '' },
        { participantId: 'p1', date: '2026-12-10', slot: 'all', status: 'yes', note: '', updatedAt: '' },
        { participantId: 'p1', date: '2026-12-20', slot: 'all', status: 'maybe', note: '', updatedAt: '' },
      ],
      votes: [],
      pollOptions: [],
    });

    await render(
      <InteractiveCalendar
        currentMonth="2026-11"
        onChangeMonth={() => {}}
        participants={participants}
        me={participants[0]}
        granularity="day"
        activeSlot="all"
        onChangeActiveSlot={() => {}}
        holidayCountry="ES"
        requiredParticipantIds={[]}
        onlineParticipantIds={new Set()}
        myAvailabilityMap={new Map()}
        mySlotAvailabilityMap={new Map()}
        summaries={summaries}
        selectedDate={null}
        onSelectDate={() => {}}
        confirmedDate={null}
        filterParticipantIds={[]}
        onToggleFilterParticipant={() => {}}
        onClearFilters={() => {}}
        onCommitAvailability={() => {}}
        canUndo={false}
        onUndo={() => {}}
        onRequireIdentity={() => {}}
      />
    );

    expect(container.querySelector('[data-month-activity="prev"]')).not.toBeNull();
    expect(container.querySelector('[data-month-activity="next"]')).not.toBeNull();
    expect(container.querySelector('[data-month-activity="2026-12"]')).not.toBeNull();
    expect(container.querySelector('[data-month-activity="2026-11"]')).toBeNull();
  });

  it('Q5 & Q6: HomePage 1-tap templates (ES & EN) and startMonth/endMonth inputs submit cleanly; PlanSettingsModal updates month window', async () => {
    const db = new ShalendarDB(':memory:');
    try {
      const app = createApp(db);
      const opened: string[] = [];
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => app.request(url, init));

      await render(
        <HomePage
          onOpenPlan={(slug) => opened.push(slug)}
          theme="light"
          onToggleTheme={() => {}}
        />
      );

      // Verify all 4 ES templates exist
      expect(container.querySelector('[data-template-id="meal"]')?.textContent).toContain('Cena / Comida');
      expect(container.querySelector('[data-template-id="getaway"]')?.textContent).toContain('Escapada finde');
      expect(container.querySelector('[data-template-id="sport"]')?.textContent).toContain('Deporte / Quedada');
      expect(container.querySelector('[data-template-id="meeting"]')?.textContent).toContain('Reunión');

      // Click "Escapada finde" template -> sets durationDays=2, granularity=day, emoji=🏔️
      await click(container.querySelector('[data-template-id="getaway"]')!);
      await enter(container.querySelector<HTMLInputElement>('#plan-title')!, 'Casa Rural Pirineos');
      await enter(container.querySelector<HTMLInputElement>('#organizer-name')!, 'Ana');

      // Open advanced options and set startMonth / endMonth (Q5)
      const advBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Franjas horarias')
      )!;
      await click(advBtn);

      const startInput = container.querySelector<HTMLInputElement>('#plan-start-month')!;
      const endInput = container.querySelector<HTMLInputElement>('#plan-end-month')!;
      await enter(startInput, '2027-03');
      await enter(endInput, '2027-05');

      const form = container.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await settle(() => opened.length === 1);

      const createdSnap = db.getPlanSnapshotBySlug(opened[0])!;
      expect(createdSnap.plan.emoji).toBe('🏔️');
      expect(createdSnap.plan.granularity).toBe('day');
      expect(createdSnap.plan.durationDays).toBe(2);
      expect(createdSnap.plan.retentionPolicy).toBe('sliding_inactivity');
      expect(createdSnap.plan.retentionDays).toBe(90);
      expect(createdSnap.plan.startMonth).toBe('2027-03');
      expect(createdSnap.plan.endMonth).toBe('2027-05');

      // Also verify EN template labels
      localStorage.setItem('shalendar:lang', 'en');
      await remount();
      await render(
        <HomePage
          onOpenPlan={() => {}}
          theme="light"
          onToggleTheme={() => {}}
        />
      );
      expect(container.querySelector('[data-template-id="meal"]')?.textContent).toContain('Dinner / Lunch');
      expect(container.querySelector('[data-template-id="meeting"]')?.textContent).toContain('Meeting');

      // PlanSettingsModal updates startMonth / endMonth
      const onSave = vi.fn(async () => {});
      await render(
        <PlanSettingsModal
          open
          onClose={() => {}}
          plan={createdSnap.plan}
          participants={createdSnap.participants}
          onSave={onSave}
          onExtendExpiration={async () => {}}
          onExportBackup={() => {}}
          onRemoveParticipant={async () => {}}
          onDeletePlan={async () => {}}
        />
      );
      const settingsStart = container.querySelector<HTMLInputElement>('#settings-start-month')!;
      const settingsEnd = container.querySelector<HTMLInputElement>('#settings-end-month')!;
      expect(settingsStart.value).toBe('2027-03');
      expect(settingsEnd.value).toBe('2027-05');
      await enter(settingsStart, '2027-04');
      await enter(settingsEnd, '2027-06');
      const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Save settings')
      )!;
      await click(saveBtn);
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({ startMonth: '2027-04', endMonth: '2027-06' })
      );
    } finally {
      db.close();
    }
  });

  it('Northflank hardening: shows dismissible warning banner when /api/health reports persistentStorage=false and hides when persistentStorage=true', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/health') {
          return new Response(
            JSON.stringify({ ok: true, driver: 'sqlite', persistentStorage: false }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ plans: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );

    await render(<HomePage onOpenPlan={() => {}} theme="light" onToggleTheme={() => {}} />);
    await settle(() => container.querySelector('[data-testid="storage-warning-banner"]') !== null);

    const banner = container.querySelector('[data-testid="storage-warning-banner"]')!;
    expect(banner.textContent).toMatch(/almacenamiento temporal/i);

    // Dismiss button hides banner
    const closeBtn = banner.querySelector('button')!;
    await click(closeBtn);
    expect(container.querySelector('[data-testid="storage-warning-banner"]')).toBeNull();

    // When persistentStorage=true, banner does NOT appear
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/health') {
          return new Response(
            JSON.stringify({ ok: true, driver: 'postgres', persistentStorage: true }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ plans: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
    await render(<HomePage onOpenPlan={() => {}} theme="light" onToggleTheme={() => {}} />);
    await act(async () => new Promise((r) => setTimeout(r, 40)));
    expect(container.querySelector('[data-testid="storage-warning-banner"]')).toBeNull();
  });
});
