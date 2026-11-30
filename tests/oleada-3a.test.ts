import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { ShalendarDB } from '../server/db.js';
import { createApp } from '../server/app.js';
import { PlanEventHub } from '../server/events.js';
import { PostgresShalendarStore } from '../server/persistence/postgres-store.js';
import { loadPersistenceConfig } from '../server/persistence/config.js';
import type { PgPoolLike } from '../server/persistence/pool.js';
import { asShalendarStore } from '../server/persistence/sqlite-store.js';
import type { ShalendarStore } from '../server/store.js';
import type { CreatePlanResponse, PlanSnapshot } from '../shared/types.js';

describe.each(['SQLite', 'PostgreSQL'] as const)('Oleada 3A backend parity: %s', (driver) => {
  let store: ShalendarStore;
  let sqlite: ShalendarDB | undefined;
  let pg: PGlite | undefined;
  let app: ReturnType<typeof createApp>;
  const hub = new PlanEventHub();

  beforeAll(async () => {
    if (driver === 'SQLite') {
      sqlite = new ShalendarDB(':memory:');
      store = asShalendarStore(sqlite);
    } else {
      pg = new PGlite();
      await pg.exec(
        fs.readFileSync(
          new URL('../server/persistence/migrations/001_initial_schema.sql', import.meta.url),
          'utf8'
        )
      );
      await pg.exec(
        fs.readFileSync(
          new URL('../server/persistence/migrations/002_meal_slots.sql', import.meta.url),
          'utf8'
        )
      );
      await pg.exec(
        fs.readFileSync(
          new URL('../server/persistence/migrations/003_oleada_3b.sql', import.meta.url),
          'utf8'
        )
      );
      const pool: PgPoolLike = {
        async query<T>(sql: string, values?: readonly unknown[]) {
          const result = await pg!.query<T>(sql, values ? [...values] : []);
          return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
        },
        async connect() {
          return { query: pool.query, release() {} };
        },
        async end() {
          await pg!.close();
        },
      };
      store = new PostgresShalendarStore(pool, loadPersistenceConfig({}));
    }

    app = createApp(store, hub, undefined, {
      maxPlansPerHourPerIp: 500,
      maxWritesPerMinutePerIp: 1000,
    });
  }, 30000);

  afterAll(async () => {
    await store?.close();
  });

  async function req(
    route: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {}
  ) {
    const response = await app.request('/api' + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, headers: response.headers, data: (await response.json()) as any };
  }

  async function fixture(extra = {}) {
    const created = await req('/plans', 'POST', {
      title: 'Cena Navidad',
      location: 'Madrid Centro',
      organizerName: 'Ana',
      organizerPin: '1234',
      retentionPolicy: 'persistent',
      startMonth: '2026-11',
      endMonth: '2027-01',
      ...extra,
    });
    expect(created.status).toBe(201);
    const data = created.data as CreatePlanResponse;
    const base = '/plans/' + data.plan.slug;
    const guest = await req(base + '/participants', 'POST', { name: 'Luis', pin: '5678' });
    expect(guest.status).toBe(201);
    const other = await req(base + '/participants', 'POST', { name: 'Marta' });
    expect(other.status).toBe(201);
    return {
      base,
      ...data,
      owner: data.participant,
      guest: guest.data.participant,
      other: other.data.participant,
      auth: { 'X-Participant-Token': data.participantToken },
      admin: { 'X-Admin-Token': data.adminToken },
      guestAuth: { 'X-Participant-Token': guest.data.participantToken },
      otherAuth: { 'X-Participant-Token': other.data.participantToken },
    };
  }

  it('Q7: deletes comments only by author or organizer', async () => {
    const f = await fixture();
    const c1 = await req(
      f.base + '/comments',
      'POST',
      { participantId: f.guest.id, body: 'Mensaje con errata' },
      f.guestAuth
    );
    expect(c1.status).toBe(201);
    const commentId = c1.data.comment.id as string;

    // Another participant cannot delete guest's comment
    expect((await req(`${f.base}/comments/${commentId}`, 'DELETE', undefined, f.otherAuth)).status).toBe(403);
    // Unauthenticated cannot delete
    expect((await req(`${f.base}/comments/${commentId}`, 'DELETE')).status).toBe(403);

    // Author can delete their own comment
    const deletedByAuthor = await req(`${f.base}/comments/${commentId}`, 'DELETE', undefined, f.guestAuth);
    expect(deletedByAuthor.status).toBe(200);
    expect(deletedByAuthor.data.snapshot.comments).toEqual([]);

    // Organizer can delete any participant's comment
    const c2 = await req(
      f.base + '/comments',
      'POST',
      { participantId: f.guest.id, date: '2026-12-19', body: 'Comentario en día' },
      f.guestAuth
    );
    const delByAdmin = await req(`${f.base}/comments/${c2.data.comment.id}`, 'DELETE', undefined, f.admin);
    expect(delByAdmin.status).toBe(200);
    expect(delByAdmin.data.snapshot.comments).toEqual([]);
  });

  it('Q7: edits carpool rides inline while preserving booked passengers and enforcing minimum seats', async () => {
    const f = await fixture();
    const ride = await req(
      f.base + '/carpools',
      'POST',
      {
        driverId: f.owner.id,
        origin: 'Metro Moncloa',
        seatsTotal: 3,
        departureTime: '19:30',
        notes: 'Coche gris',
      },
      f.auth
    );
    expect(ride.status).toBe(201);
    const rideId = ride.data.rideId as string;

    // Book two passengers
    expect(
      (await req(`${f.base}/carpools/${rideId}/toggle`, 'POST', { participantId: f.guest.id }, f.guestAuth)).status
    ).toBe(200);
    expect(
      (await req(`${f.base}/carpools/${rideId}/toggle`, 'POST', { participantId: f.other.id }, f.otherAuth)).status
    ).toBe(200);

    // Non-driver cannot edit
    expect(
      (await req(`${f.base}/carpools/${rideId}`, 'PATCH', { departureTime: '20:00' }, f.guestAuth)).status
    ).toBe(403);

    // Cannot reduce seats below already-booked passengers (2)
    const tooFew = await req(`${f.base}/carpools/${rideId}`, 'PATCH', { seatsTotal: 1 }, f.auth);
    expect(tooFew.status).toBe(400);

    // Driver updates departure time, origin, seats and notes -> passengers remain intact!
    const updated = await req(
      `${f.base}/carpools/${rideId}`,
      'PATCH',
      { origin: 'Plaza Castilla', seatsTotal: 2, departureTime: '20:15', notes: 'Salimos puntuales' },
      f.auth
    );
    expect(updated.status).toBe(200);
    const savedRide = updated.data.snapshot.carpools.find((c: any) => c.id === rideId);
    expect(savedRide).toMatchObject({
      origin: 'Plaza Castilla',
      seatsTotal: 2,
      departureTime: '20:15',
      notes: 'Salimos puntuales',
    });
    expect(savedRide.passengerIds).toHaveLength(2);
    expect(savedRide.passengerIds).toContain(f.guest.id);
    expect(savedRide.passengerIds).toContain(f.other.id);
  });

  it('Q7: prunes removed participant from plan.requiredParticipantIds', async () => {
    const f = await fixture();
    const patched = await req(
      f.base,
      'PATCH',
      { requiredParticipantIds: [f.owner.id, f.guest.id] },
      f.admin
    );
    expect(patched.status).toBe(200);
    expect(patched.data.plan.requiredParticipantIds).toEqual([f.owner.id, f.guest.id]);

    const removed = await req(`${f.base}/participants/${f.guest.id}`, 'DELETE', undefined, f.admin);
    expect(removed.status).toBe(200);
    expect(removed.data.snapshot.plan.requiredParticipantIds).toEqual([f.owner.id]);
  });

  it('S1: SSE stream tickets are single-use and query-string participantToken is ignored', async () => {
    const f = await fixture({ blindVoting: true });
    await req(
      f.base + '/votes/toggle',
      'POST',
      { participantId: f.owner.id, date: '2026-12-19' },
      f.auth
    );

    // Missing token -> 401
    expect((await req(f.base + '/stream-ticket', 'POST')).status).toBe(401);

    // Valid token -> issues single-use ticket
    const ticketRes = await req(f.base + '/stream-ticket', 'POST', undefined, f.auth);
    expect(ticketRes.status).toBe(200);
    const ticket = ticketRes.data.ticket as string;
    expect(ticket).toBeTruthy();
    expect(ticket).not.toBe(f.participantToken);

    async function readFirstSnapshot(qs: string): Promise<PlanSnapshot> {
      const controller = new AbortController();
      const response = await app.request(`/api${f.base}/stream${qs}`, { signal: controller.signal });
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const end = buf.indexOf('\n\n');
          if (end >= 0) {
            const block = buf.slice(0, end);
            buf = buf.slice(end + 2);
            if (block.startsWith('event: snapshot')) {
              return JSON.parse(block.split('\ndata: ')[1]);
            }
            continue;
          }
          const chunk = await reader.read();
          if (chunk.done) throw new Error('Stream ended');
          buf += decoder.decode(chunk.value, { stream: true });
        }
      } finally {
        controller.abort();
        await reader.cancel().catch(() => {});
      }
    }

    // First use of ticket sees own blind vote
    const first = await readFirstSnapshot(`?ticket=${encodeURIComponent(ticket)}`);
    expect(first.votes.map((v) => v.participantId)).toEqual([f.owner.id]);

    // Reusing the same ticket is rejected (degrades to anonymous)
    const reused = await readFirstSnapshot(`?ticket=${encodeURIComponent(ticket)}`);
    expect(reused.votes).toEqual([]);

    // Permanent participantToken in URL is never accepted
    const leaked = await readFirstSnapshot(`?participantToken=${encodeURIComponent(f.participantToken)}`);
    expect(leaked.votes).toEqual([]);
  });
});

describe('Oleada 3A: OG PNG, security headers, anti-spoofing rate limiting & quotas', () => {
  it('Q2 & Q3: serves real 1200x630 PNG OG cards and sets baseline security headers + HTML CSP', async () => {
    const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), 'shalendar-3a-static-'));
    fs.writeFileSync(
      path.join(tmpStatic, 'index.html'),
      '<!doctype html><html><head><title>Shalendar</title></head><body><div id="root"></div></body></html>'
    );
    const db = new ShalendarDB(':memory:');
    const app = createApp(db, new PlanEventHub(), tmpStatic);

    try {
      const created = (await (
        await app.request('/api/plans', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '🎄 Cena de Navidad',
            location: 'Restaurante El Mirador',
            organizerName: 'Ana',
          }),
        })
      ).json()) as CreatePlanResponse;

      // PNG Open Graph endpoint
      const pngRes = await app.request(`/api/plans/${created.plan.slug}/og.png`);
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get('content-type')).toBe('image/png');
      expect(pngRes.headers.get('referrer-policy')).toBe('no-referrer');
      expect(pngRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(pngRes.headers.get('x-frame-options')).toBe('DENY');

      const bytes = new Uint8Array(await pngRes.arrayBuffer());
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect(bytes.length).toBeGreaterThan(5000);

      // SVG endpoint stays available & sandboxed
      const svgRes = await app.request(`/api/plans/${created.plan.slug}/og.svg`);
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
      expect(svgRes.headers.get('content-security-policy')).toContain('sandbox');

      // HTML fallback includes PNG og:image and strict CSP
      const htmlRes = await app.request(`/e/${created.plan.slug}`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get('referrer-policy')).toBe('no-referrer');
      expect(htmlRes.headers.get('content-security-policy')).toContain("object-src 'none'");
      expect(htmlRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      const html = await htmlRes.text();
      expect(html).toContain(`/api/plans/${created.plan.slug}/og.png`);
    } finally {
      db.close();
      fs.rmSync(tmpStatic, { recursive: true, force: true });
    }
  });

  it('S2: blocks X-Forwarded-For spoofing, enforces write/lookup limits, per-plan quotas, and SSE caps', async () => {
    const db = new ShalendarDB(':memory:');
    const hub = new PlanEventHub();
    const app = createApp(db, hub, undefined, {
      trustProxy: true,
      trustProxyHops: 1,
      maxPlansPerHourPerIp: 2,
      maxLookupsPerMinutePerIp: 2,
      maxWritesPerMinutePerIp: 15,
      maxParticipantsPerPlan: 2,
      maxCommentsPerPlan: 1,
      maxSubPollsPerPlan: 1,
      maxSubPollOptionsPerPoll: 1,
      maxChecklistItemsPerPlan: 1,
      maxCarpoolsPerPlan: 1,
      maxSsePerIp: 1,
    });

    try {
      // Attacker spoofs different X-Forwarded-For left prefixes while proxy appends real IP 203.0.113.9
      const makePlan = (spoofedPrefix: string) =>
        app.request('/api/plans', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': `${spoofedPrefix}, 203.0.113.9`,
          },
          body: JSON.stringify({ title: 'Plan ' + spoofedPrefix, organizerName: 'Ana' }),
        });

      const p1Res = await makePlan('1.1.1.1');
      expect(p1Res.status).toBe(201);
      const p1 = (await p1Res.json()) as CreatePlanResponse;
      expect((await makePlan('2.2.2.2')).status).toBe(201);
      // 3rd attempt from same real IP behind proxy is blocked despite new spoofed prefix!
      expect((await makePlan('3.3.3.3')).status).toBe(429);

      // Lookup rate limiter
      const lookup = () =>
        app.request('/api/plans/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.50' },
          body: JSON.stringify({ slugs: [p1.plan.slug] }),
        });
      expect((await lookup()).status).toBe(200);
      expect((await lookup()).status).toBe(200);
      expect((await lookup()).status).toBe(429);

      // Per-plan quotas (from clean IP 203.0.113.77)
      const ipHdr = { 'x-forwarded-for': '203.0.113.77' };
      const auth = { ...ipHdr, 'Content-Type': 'application/json', 'X-Participant-Token': p1.participantToken };
      const base = `/api/plans/${p1.plan.slug}`;

      // Participants cap = 2 (owner is #1)
      expect(
        (await app.request(`${base}/participants`, { method: 'POST', headers: { ...ipHdr, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'P2' }) })).status
      ).toBe(201);
      expect(
        (await app.request(`${base}/participants`, { method: 'POST', headers: { ...ipHdr, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'P3' }) })).status
      ).toBe(400);

      // Comments cap = 1
      expect(
        (await app.request(`${base}/comments`, { method: 'POST', headers: auth, body: JSON.stringify({ participantId: p1.participant.id, body: 'First' }) })).status
      ).toBe(201);
      expect(
        (await app.request(`${base}/comments`, { method: 'POST', headers: auth, body: JSON.stringify({ participantId: p1.participant.id, body: 'Second' }) })).status
      ).toBe(400);

      // Checklist cap = 1
      expect(
        (await app.request(`${base}/checklist`, { method: 'POST', headers: auth, body: JSON.stringify({ title: 'Ice' }) })).status
      ).toBe(201);
      expect(
        (await app.request(`${base}/checklist`, { method: 'POST', headers: auth, body: JSON.stringify({ title: 'Cups' }) })).status
      ).toBe(400);

      // Carpool cap = 1
      expect(
        (await app.request(`${base}/carpools`, { method: 'POST', headers: auth, body: JSON.stringify({ driverId: p1.participant.id, origin: 'Sol', seatsTotal: 3 }) })).status
      ).toBe(201);
      expect(
        (await app.request(`${base}/carpools`, { method: 'POST', headers: auth, body: JSON.stringify({ driverId: p1.participant.id, origin: 'Atocha', seatsTotal: 3 }) })).status
      ).toBe(400);

      // Sub-poll + option caps = 1
      const pollRes = await app.request(`${base}/sub-polls`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ category: 'place', question: 'Where?', initialOptions: [{ title: 'A' }] }),
      });
      expect(pollRes.status).toBe(201);
      const { pollId } = (await pollRes.json()) as { pollId: string };
      expect(
        (await app.request(`${base}/sub-polls`, { method: 'POST', headers: auth, body: JSON.stringify({ category: 'other', question: 'Second?' }) })).status
      ).toBe(400);
      expect(
        (await app.request(`${base}/sub-polls/${pollId}/options`, { method: 'POST', headers: auth, body: JSON.stringify({ title: 'B' }) })).status
      ).toBe(400);

      // Write rate limiter (15 writes/min) trips cleanly on a dedicated IP
      const spamHdr = { 'x-forwarded-for': '203.0.113.88', 'Content-Type': 'application/json' };
      let hit429 = false;
      for (let i = 0; i < 18; i++) {
        const res = await app.request(`${base}/stream-ticket`, { method: 'POST', headers: spamHdr });
        if (res.status === 429) {
          hit429 = true;
          break;
        }
      }
      expect(hit429).toBe(true);

      // Per-IP SSE cap = 1
      const c1 = new AbortController();
      const s1 = await app.request(`${base}/stream?skipInitial=1`, {
        headers: { 'x-forwarded-for': '203.0.113.99' },
        signal: c1.signal,
      });
      expect(s1.status).toBe(200);
      // Read initial presence chunk so subscribe() has definitely run
      const r1 = s1.body!.getReader();
      await r1.read();

      const s2 = await app.request(`${base}/stream?skipInitial=1`, {
        headers: { 'x-forwarded-for': '203.0.113.99' },
      });
      expect(s2.status).toBe(429);

      // Closing first stream frees the SSE slot
      c1.abort();
      await r1.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, 30));

      const c3 = new AbortController();
      const s3 = await app.request(`${base}/stream?skipInitial=1`, {
        headers: { 'x-forwarded-for': '203.0.113.99' },
        signal: c3.signal,
      });
      expect(s3.status).toBe(200);
      c3.abort();
      await s3.body?.cancel().catch(() => {});
    } finally {
      db.close();
    }
  });
});
