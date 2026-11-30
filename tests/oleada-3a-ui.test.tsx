// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShalendarDB } from '../server/db.js';
import { createApp } from '../server/app.js';
import { I18nProvider } from '../src/lib/i18n.js';
import { saveAdminToken, saveParticipantId, saveParticipantToken } from '../src/lib/storage.js';
import { PlanView } from '../src/components/PlanView.js';
import { IdentityModal } from '../src/components/IdentityModal.js';
import { PlanLogisticsPanel } from '../src/components/PlanLogisticsPanel.js';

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
async function click(element: Element) {
  await act(async () => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
}
async function enter(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function settle(predicate: () => boolean) {
  for (let i = 0; i < 60; i++) {
    if (predicate()) return;
    await act(async () => new Promise((r) => setTimeout(r, 15)));
  }
  expect(predicate()).toBe(true);
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('shalendar:lang', 'en');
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

describe('Oleada 3A UI micro-fixes & SSE skipInitial', () => {
  it('Q7: IdentityModal exposes Remove PIN button and submits explicit pin="" when editing', async () => {
    const db = new ShalendarDB(':memory:');
    try {
      const created = db.createPlan({ title: 'Dinner', organizerName: 'Ana', organizerPin: '1234' });
      const onUpdateProfile = vi.fn(async () => {});
      await render(
        <IdentityModal
          open
          mode="edit"
          plan={created.plan}
          participantCount={1}
          currentParticipant={created.participant}
          onClose={() => {}}
          onJoinNew={async () => {}}
          onClaimExisting={async () => {}}
          onUpdateProfile={onUpdateProfile}
        />
      );

      const removePinBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Remove PIN')
      );
      expect(removePinBtn).toBeTruthy();
      await click(removePinBtn!);
      expect(container.textContent).toContain('Your PIN will be removed when you save.');

      const saveBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Save changes')
      )!;
      await click(saveBtn);
      expect(onUpdateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Ana', pin: '' })
      );
    } finally {
      db.close();
    }
  });

  it('Q7: PlanLogisticsPanel supports inline editing for checklist items and carpool rides', async () => {
    const db = new ShalendarDB(':memory:');
    try {
      const created = db.createPlan({ title: 'Roadtrip', organizerName: 'Ana' });
      const guest = db.addOrGetParticipant(created.plan.id, { name: 'Luis' });
      const itemId = db.addChecklistItem(created.plan.id, 'Bring ice', created.participant.id, created.participant.id);
      const rideId = db.addCarpoolRide(created.plan.id, created.participant.id, 'Moncloa', 3, '19:00', 'Trunk space');
      db.toggleCarpoolSeat(created.plan.id, rideId, guest.participant.id);
      const snap = db.getPlanSnapshotBySlug(created.plan.slug)!;

      const onUpdateChecklistItem = vi.fn(async () => {});
      const onUpdateCarpool = vi.fn(async () => {});

      await render(
        <PlanLogisticsPanel
          participants={snap.participants}
          me={created.participant}
          isAdmin
          subPolls={snap.subPolls}
          checklist={snap.checklist}
          carpools={snap.carpools}
          onCreateSubPoll={async () => {}}
          onAddSubPollOption={async () => {}}
          onToggleSubPollVote={async () => {}}
          onSetSubPollWinner={async () => {}}
          onDeleteSubPoll={async () => {}}
          onAddChecklistItem={async () => {}}
          onUpdateChecklistItem={onUpdateChecklistItem}
          onDeleteChecklistItem={async () => {}}
          onAddCarpool={async () => {}}
          onUpdateCarpool={onUpdateCarpool}
          onToggleCarpoolSeat={async () => {}}
          onDeleteCarpool={async () => {}}
          onRequireIdentity={() => {}}
        />
      );

      // Edit checklist item inline
      const editTaskBtn = container.querySelector('button[aria-label="Edit task"]')!;
      expect(editTaskBtn).toBeTruthy();
      await click(editTaskBtn);
      const taskInput = container.querySelector<HTMLInputElement>('input[value="Bring ice"]')!;
      await enter(taskInput, 'Bring 2 bags of ice');
      await click(container.querySelector('button[aria-label="Save"]')!);
      expect(onUpdateChecklistItem).toHaveBeenCalledWith(itemId, { title: 'Bring 2 bags of ice' });

      // Edit carpool ride inline
      const editCarBtn = container.querySelector('button[aria-label="Edit ride"]')!;
      expect(editCarBtn).toBeTruthy();
      await click(editCarBtn);
      const originInput = container.querySelector<HTMLInputElement>('input[value="Moncloa"]')!;
      await enter(originInput, 'Plaza Castilla');
      const saveCarBtn = Array.from(container.querySelectorAll('form button[type="submit"]')).find(
        (b) => b.textContent?.trim() === 'Save'
      )!;
      await click(saveCarBtn);
      expect(onUpdateCarpool).toHaveBeenCalledWith(rideId, {
        origin: 'Plaza Castilla',
        seatsTotal: 3,
        departureTime: '19:00',
        notes: 'Trunk space',
      });
    } finally {
      db.close();
    }
  });

  it('Q1 & Q7: PlanView uses skipInitial=1 + SSE ticket, shows comment timestamps & delete, and offers mobile Erase brush', async () => {
    // Emulate mobile viewport (< 1024px)
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: true,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      }),
    });

    const db = new ShalendarDB(':memory:');
    try {
      const created = db.createPlan({ title: 'Navidad', organizerName: 'Ana' });
      db.addComment(created.plan.id, created.participant.id, 'Llevo turrón');
      saveParticipantId(created.plan.slug, created.participant.id);
      saveParticipantToken(created.plan.slug, created.participantToken);
      saveAdminToken(created.plan.slug, created.adminToken);

      const app = createApp(db);
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => app.request(url, init));

      await render(
        <PlanView slug={created.plan.slug} onGoHome={() => {}} theme="light" onToggleTheme={() => {}} />
      );

      await settle(() => FakeEventSource.instances.length === 1);
      expect(FakeEventSource.instances[0].url).toContain('skipInitial=1');
      expect(FakeEventSource.instances[0].url).toContain('ticket=');
      expect(FakeEventSource.instances[0].url).not.toContain(created.participantToken);

      // Mobile paint mode exposes Erase brush
      const paintCta = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Mark my days')
      )!;
      await click(paintCta);
      const eraseBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Erase')
      );
      expect(eraseBtn).toBeTruthy();

      // Switch to Group tab to verify comment timestamp & delete button
      const groupTab = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Group')
      )!;
      await click(groupTab);
      expect(container.textContent).toContain('Llevo turrón');
      expect(container.querySelector('time')).toBeTruthy();

      const deleteBtn = container.querySelector('button[aria-label="Delete comment"]')!;
      expect(deleteBtn).toBeTruthy();
      await click(deleteBtn);
      await settle(() => !container.textContent?.includes('Llevo turrón'));
      expect(db.getPlanSnapshotBySlug(created.plan.slug)!.comments).toEqual([]);
    } finally {
      db.close();
    }
  });
});
