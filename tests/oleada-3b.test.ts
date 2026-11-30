import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { ShalendarDB } from '../server/db.js';
import { createApp } from '../server/app.js';
import { PlanEventHub } from '../server/events.js';
import { PostgresShalendarStore } from '../server/persistence/postgres-store.js';
import { loadPersistenceConfig } from '../server/persistence/config.js';
import { runMigrations } from '../server/persistence/migrator.js';
import { hashToken } from '../server/persistence/security.js';
import type { PgPoolLike } from '../server/persistence/pool.js';
import { asShalendarStore } from '../server/persistence/sqlite-store.js';
import type { ShalendarStore } from '../server/store.js';
import type { CreatePlanResponse, PlanSnapshot } from '../shared/types.js';

function createPGlitePool(pg: PGlite): PgPoolLike {
  const pool: PgPoolLike = {
    async query<T>(sql: string, values?: readonly unknown[]) {
      if (!values || values.length === 0) {
        const results = await pg.exec(sql);
        const last = results[results.length - 1];
        return {
          rows: (last?.rows ?? []) as T[],
          rowCount: last?.affectedRows ?? last?.rows?.length ?? 0,
        };
      }
      const result = await pg.query<T>(sql, [...values]);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    },
    async connect() {
      return { query: pool.query, release() {} };
    },
    async end() {
      await pg.close();
    },
  };
  return pool;
}

describe.each(['SQLite', 'PostgreSQL'] as const)('Oleada 3B backend parity: %s', (driver) => {
  let store: ShalendarStore;
  let sqlite: ShalendarDB | undefined;
  let pg: PGlite | undefined;
  let clientDistDir: string;
  let app: ReturnType<typeof createApp>;
  const hub = new PlanEventHub();

  beforeAll(async () => {
    clientDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shalendar-3b-dist-'));
    fs.writeFileSync(
      path.join(clientDistDir, 'index.html'),
      '<!doctype html><html><head><title>Shalendar</title><meta property="og:title" content="Shalendar" /><meta property="og:description" content="Shalendar" /><meta name="description" content="Shalendar" /><meta property="og:image" content="" /><meta name="twitter:image" content="" /></head><body></body></html>',
      'utf8'
    );
    if (driver === 'SQLite') {
      sqlite = new ShalendarDB(':memory:');
      store = asShalendarStore(sqlite);
    } else {
      pg = new PGlite();
      const pool = createPGlitePool(pg);
      await runMigrations(pool);
      store = new PostgresShalendarStore(pool, loadPersistenceConfig({}));
    }
    app = createApp(store, hub, clientDistDir, { maxPlansPerHourPerIp: 500 });
  }, 30000);

  afterAll(async () => {
    await store?.close();
    try {
      fs.rmSync(clientDistDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // ignore Windows cleanup races
    }
  });

  async function req(
    urlPath: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {}
  ) {
    const res = await app.request('/api' + urlPath, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, data: (await res.json()) as any, res };
  }

  it('P1: nominates, votes, removes, confirms by (date, slot) and renders confirmed slot in OG SVG/PNG/HTML', async () => {
    const created = await req('/plans', 'POST', {
      title: 'Comida y Cena de Equipo',
      organizerName: 'Ana',
      granularity: 'meals',
      enabledSlots: ['lunch', 'dinner'],
      maxVotesPerUser: 2,
      startMonth: '2026-12',
      endMonth: '2026-12',
      retentionPolicy: 'persistent',
    });
    expect(created.status).toBe(201);
    const planRes = created.data as CreatePlanResponse;
    const base = `/plans/${planRes.plan.slug}`;
    const anaAuth = { 'X-Participant-Token': planRes.participantToken };
    const adminAuth = { 'X-Admin-Token': planRes.adminToken };

    const carlosRes = await req(`${base}/participants`, 'POST', { name: 'Carlos' });
    expect(carlosRes.status).toBe(201);
    const carlos = carlosRes.data.participant;
    const carlosAuth = { 'X-Participant-Token': carlosRes.data.participantToken as string };

    // Ana available for lunch & dinner; Carlos available for dinner only on Dec 19
    await req(
      `${base}/availability`,
      'PUT',
      {
        participantId: planRes.participant.id,
        changes: [
          { date: '2026-12-19', slot: 'lunch', status: 'yes' },
          { date: '2026-12-19', slot: 'dinner', status: 'yes' },
        ],
      },
      anaAuth
    );
    await req(
      `${base}/availability`,
      'PUT',
      {
        participantId: carlos.id,
        changes: [
          { date: '2026-12-19', slot: 'lunch', status: 'no' },
          { date: '2026-12-19', slot: 'dinner', status: 'yes' },
        ],
      },
      carlosAuth
    );

    // Nominate two distinct slots on the exact same date
    const nomLunch = await req(
      `${base}/poll-options`,
      'POST',
      { participantId: planRes.participant.id, date: '2026-12-19', slot: 'lunch', label: 'Tapas mediodía' },
      anaAuth
    );
    expect(nomLunch.status).toBe(201);

    const nomDinner = await req(
      `${base}/poll-options`,
      'POST',
      { participantId: carlos.id, date: '2026-12-19', slot: 'dinner', label: 'Cena oficial' },
      carlosAuth
    );
    expect(nomDinner.status).toBe(201);
    expect(nomDinner.data.snapshot.pollOptions).toHaveLength(2);

    // Omitting slot defaults to 'all' for full backward compatibility
    const nomDefault = await req(
      `${base}/poll-options`,
      'POST',
      { participantId: planRes.participant.id, date: '2026-12-20', label: 'Cualquier hora' },
      anaAuth
    );
    expect(nomDefault.status).toBe(201);
    expect(
      nomDefault.data.snapshot.pollOptions.find((o: any) => o.date === '2026-12-20')?.slot
    ).toBe('all');

    // Vote separately for (2026-12-19, lunch) and (2026-12-19, dinner)
    const v1 = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: planRes.participant.id, date: '2026-12-19', slot: 'lunch' },
      anaAuth
    );
    expect(v1.status).toBe(200);
    expect(v1.data.voted).toBe(true);

    const v2 = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: planRes.participant.id, date: '2026-12-19', slot: 'dinner' },
      anaAuth
    );
    expect(v2.status).toBe(200);
    expect(v2.data.voted).toBe(true);

    // Max votes = 2 enforced across (date, slot) combinations
    const v3 = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: planRes.participant.id, date: '2026-12-20' },
      anaAuth
    );
    expect(v3.status).toBe(400);

    // Carlos votes for dinner -> 2 votes on dinner, 1 on lunch
    const vCarlos = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: carlos.id, date: '2026-12-19', slot: 'dinner' },
      carlosAuth
    );
    expect(vCarlos.status).toBe(200);
    const snapAfterVotes = vCarlos.data.snapshot as PlanSnapshot;
    expect(snapAfterVotes.votes.filter((v) => v.date === '2026-12-19' && v.slot === 'dinner')).toHaveLength(2);
    expect(snapAfterVotes.votes.filter((v) => v.date === '2026-12-19' && v.slot === 'lunch')).toHaveLength(1);

    // Unvoting lunch keeps dinner intact
    const unvoteLunch = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: planRes.participant.id, date: '2026-12-19', slot: 'lunch' },
      anaAuth
    );
    expect(unvoteLunch.status).toBe(200);
    expect(unvoteLunch.data.voted).toBe(false);
    expect(
      (unvoteLunch.data.snapshot as PlanSnapshot).votes.filter(
        (v) => v.date === '2026-12-19' && v.slot === 'dinner'
      )
    ).toHaveLength(2);

    // Invalid ?slot= on DELETE returns 400
    const badDel = await req(`${base}/poll-options/2026-12-19?slot=midnight`, 'DELETE', undefined, adminAuth);
    expect(badDel.status).toBe(400);

    // DELETE with ?slot=lunch removes ONLY lunch, preserving dinner
    const delLunch = await req(`${base}/poll-options/2026-12-19?slot=lunch`, 'DELETE', undefined, adminAuth);
    expect(delLunch.status).toBe(200);
    const remainingDec19 = (delLunch.data.snapshot as PlanSnapshot).pollOptions.filter(
      (o) => o.date === '2026-12-19'
    );
    expect(remainingDec19).toHaveLength(1);
    expect(remainingDec19[0].slot).toBe('dinner');

    // DELETE without ?slot= removes default 'all' option on Dec 20
    const delDefault = await req(`${base}/poll-options/2026-12-20`, 'DELETE', undefined, adminAuth);
    expect(delDefault.status).toBe(200);
    expect((delDefault.data.snapshot as PlanSnapshot).pollOptions.some((o) => o.date === '2026-12-20')).toBe(false);

    // Reject confirmedSlot without confirmedDate
    const badConfirm = await req(base, 'PATCH', { confirmedSlot: 'dinner' }, adminAuth);
    expect(badConfirm.status).toBe(400);

    // Confirm date + slot
    const confirmRes = await req(
      base,
      'PATCH',
      { confirmedDate: '2026-12-19', confirmedSlot: 'dinner', confirmedTime: '21:00' },
      adminAuth
    );
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.data.snapshot.plan.confirmedSlot).toBe('dinner');

    // OG SVG, OG PNG, and SSR /e/:slug HTML reflect the confirmed slot ("Cena")
    const ogSvg = await app.request(`/api${base}/og.svg`);
    expect(ogSvg.status).toBe(200);
    expect(await ogSvg.text()).toContain('Cena');

    const ogPng = await app.request(`/api${base}/og.png`);
    expect(ogPng.status).toBe(200);
    const pngBytes = new Uint8Array(await ogPng.arrayBuffer());
    expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const htmlRes = await app.request(`/e/${planRes.plan.slug}`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Cena');
    expect(html).toContain('21:00');

    // Reopening confirmedDate clears confirmedSlot too
    const reopenRes = await req(base, 'PATCH', { confirmedDate: null }, adminAuth);
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.data.snapshot.plan.confirmedDate).toBeNull();
    expect(reopenRes.data.snapshot.plan.confirmedSlot).toBeNull();
  });

  it('P1: whole-day plans keep v2 per-date semantics, even after a meals -> day granularity switch', async () => {
    const created = await req('/plans', 'POST', {
      title: 'Cambio de modo',
      organizerName: 'Eva',
      granularity: 'meals',
      enabledSlots: ['lunch', 'dinner'],
      maxVotesPerUser: 3,
      startMonth: '2026-12',
      endMonth: '2026-12',
      retentionPolicy: 'persistent',
    });
    expect(created.status).toBe(201);
    const planRes = created.data as CreatePlanResponse;
    const base = `/plans/${planRes.plan.slug}`;
    const evaId = planRes.participant.id;
    const evaAuth = { 'X-Participant-Token': planRes.participantToken };
    const adminAuth = { 'X-Admin-Token': planRes.adminToken };

    // While in meals mode: a dinner vote and a lunch nomination on the same date
    const dinnerVote = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: evaId, date: '2026-12-12', slot: 'dinner' },
      evaAuth
    );
    expect(dinnerVote.data.voted).toBe(true);
    await req(
      `${base}/poll-options`,
      'POST',
      { participantId: evaId, date: '2026-12-12', slot: 'lunch', label: 'Mediodía' },
      evaAuth
    );

    const switched = await req(base, 'PATCH', { granularity: 'day' }, adminAuth);
    expect(switched.status).toBe(200);
    expect(switched.data.snapshot.plan.granularity).toBe('day');

    // A slot sent to a whole-day plan is stored under 'all'
    const dayVote = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: evaId, date: '2026-12-13', slot: 'dinner' },
      evaAuth
    );
    expect(dayVote.data.voted).toBe(true);
    expect((dayVote.data.snapshot as PlanSnapshot).votes.find((v) => v.date === '2026-12-13')?.slot).toBe('all');
    const dayNomination = await req(
      `${base}/poll-options`,
      'POST',
      { participantId: evaId, date: '2026-12-14', slot: 'lunch' },
      evaAuth
    );
    expect(dayNomination.status).toBe(201);
    expect(
      (dayNomination.data.snapshot as PlanSnapshot).pollOptions.find((o) => o.date === '2026-12-14')?.slot
    ).toBe('all');

    // Toggling the date (no slot, as the day UI does) removes the vote left on 'dinner' before the switch
    const unvote = await req(
      `${base}/votes/toggle`,
      'POST',
      { participantId: evaId, date: '2026-12-12' },
      evaAuth
    );
    expect(unvote.status).toBe(200);
    expect(unvote.data.voted).toBe(false);
    expect((unvote.data.snapshot as PlanSnapshot).votes.some((v) => v.date === '2026-12-12')).toBe(false);

    // Removing a candidate date on a whole-day plan removes the options of every slot on that date
    const removed = await req(`${base}/poll-options/2026-12-12`, 'DELETE', undefined, adminAuth);
    expect(removed.status).toBe(200);
    expect((removed.data.snapshot as PlanSnapshot).pollOptions.some((o) => o.date === '2026-12-12')).toBe(false);
    expect((removed.data.snapshot as PlanSnapshot).votes.some((v) => v.date === '2026-12-13')).toBe(true);
  });

  it('S3: hashes participant_token with O(1) index, rotates on PIN claim, and preserves legacy plaintext fallback', async () => {
    const created = await req('/plans', 'POST', {
      title: 'Token Security Plan',
      organizerName: 'Laura',
      organizerPin: '1234',
      retentionPolicy: 'persistent',
    });
    expect(created.status).toBe(201);
    const planRes = created.data as CreatePlanResponse;
    const base = `/plans/${planRes.plan.slug}`;

    // Verify DB stores ONLY hash, NOT plaintext token, and index exists
    if (sqlite) {
      const row = (sqlite as any).db
        .prepare('SELECT participant_token, participant_token_hash FROM participants WHERE id = ?')
        .get(planRes.participant.id) as {
        participant_token: string | null;
        participant_token_hash: string | null;
      };
      expect(row.participant_token).toBe('');
      expect(row.participant_token_hash).toBe(hashToken(planRes.participantToken));
      expect(row.participant_token_hash).not.toBe(planRes.participantToken);

      const idx = (sqlite as any).db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_participants_plan_token_hash'")
        .get();
      expect(idx).toBeTruthy();
    } else {
      const row = (
        await pg!.query<{ participant_token: string | null; participant_token_hash: string | null }>(
          'SELECT participant_token, participant_token_hash FROM participants WHERE id = $1',
          [planRes.participant.id]
        )
      ).rows[0];
      expect(row.participant_token).toBe('');
      expect(row.participant_token_hash).toBe(hashToken(planRes.participantToken));
      expect(row.participant_token_hash).not.toBe(planRes.participantToken);

      const idx = await pg!.query(
        "SELECT indexname FROM pg_indexes WHERE indexname = 'idx_participants_plan_token_hash'"
      );
      expect(idx.rows).toHaveLength(1);
    }

    // PIN claim rotates token: old token invalidated, new token authenticates, no plaintext in DB
    const claimed = await req(`${base}/participants/claim`, 'POST', { name: 'Laura', pin: '1234' });
    expect(claimed.status).toBe(200);
    const rotatedToken = claimed.data.participantToken as string;
    expect(rotatedToken).toBeTruthy();
    expect(rotatedToken).not.toBe(planRes.participantToken);

    const oldResolve = await req(`${base}/session`, 'GET', undefined, {
      'X-Participant-Token': planRes.participantToken,
    });
    expect(oldResolve.status).toBe(200);
    expect(oldResolve.data.participant).toBeNull();

    const oldWrite = await req(
      `${base}/availability`,
      'PUT',
      { participantId: planRes.participant.id, changes: [{ date: '2026-12-10', status: 'yes' }] },
      { 'X-Participant-Token': planRes.participantToken }
    );
    expect(oldWrite.status).toBe(403);

    const newResolve = await req(`${base}/session`, 'GET', undefined, {
      'X-Participant-Token': rotatedToken,
    });
    expect(newResolve.status).toBe(200);
    expect(newResolve.data.participant?.id).toBe(planRes.participant.id);

    const newWrite = await req(
      `${base}/availability`,
      'PUT',
      { participantId: planRes.participant.id, changes: [{ date: '2026-12-10', status: 'yes' }] },
      { 'X-Participant-Token': rotatedToken }
    );
    expect(newWrite.status).toBe(200);

    // Legacy fallback: participant row with ONLY plaintext participant_token and NULL participant_token_hash
    const legacyJoin = await req(`${base}/participants`, 'POST', { name: 'LegacyUser', pin: '4321' });
    expect(legacyJoin.status).toBe(201);
    const legacyId = legacyJoin.data.participant.id as string;
    const legacyPlain = 'legacy-v2-plaintext-token-xyz';
    if (sqlite) {
      (sqlite as any).db
        .prepare('UPDATE participants SET participant_token = ?, participant_token_hash = NULL WHERE id = ?')
        .run(legacyPlain, legacyId);
    } else {
      await pg!.query(
        'UPDATE participants SET participant_token = $1, participant_token_hash = NULL WHERE id = $2',
        [legacyPlain, legacyId]
      );
    }

    const legacySession = await req(`${base}/session`, 'GET', undefined, {
      'X-Participant-Token': legacyPlain,
    });
    expect(legacySession.status).toBe(200);
    expect(legacySession.data.participant?.id).toBe(legacyId);

    const legacyWrite = await req(
      `${base}/availability`,
      'PUT',
      { participantId: legacyId, changes: [{ date: '2026-12-11', status: 'yes' }] },
      { 'X-Participant-Token': legacyPlain }
    );
    expect(legacyWrite.status).toBe(200);
  });
});

describe('S4: Postgres consolidated snapshot query', () => {
  it('fetches full PlanSnapshot with all collections in 1 single SQL query preserving exact shape & ordering', async () => {
    const pg = new PGlite();
    const basePool = createPGlitePool(pg);
    await runMigrations(basePool);

    const querySpy = vi.fn(basePool.query.bind(basePool));
    const spiedPool: PgPoolLike = {
      query: querySpy as PgPoolLike['query'],
      connect: async () => ({ query: spiedPool.query, release() {} }),
      end: () => basePool.end(),
    };

    const store = new PostgresShalendarStore(spiedPool, loadPersistenceConfig({}));
    try {
      const created = await store.createPlan({
        title: 'Consolidated Snapshot Test',
        organizerName: 'Ana',
        granularity: 'meals',
        enabledSlots: ['lunch', 'dinner'],
        blindVoting: true,
        retentionPolicy: 'persistent',
      });
      const planId = created.plan.id;
      const slug = created.plan.slug;
      const friend = await store.addOrGetParticipant(planId, { name: 'Bruno' });

      await store.setAvailabilityBatch(planId, created.participant.id, [
        { date: '2026-12-20', slot: 'dinner', status: 'yes', note: 'Genial' },
        { date: '2026-12-19', slot: 'lunch', status: 'maybe' },
      ]);
      await store.nominateDate(planId, '2026-12-20', 'Cena', created.participant.id, 'dinner');
      await store.nominateDate(planId, '2026-12-19', 'Comida', friend.participant.id, 'lunch');
      await store.toggleVote(planId, created.participant.id, '2026-12-20', 'dinner');
      await store.toggleVote(planId, friend.participant.id, '2026-12-19', 'lunch');
      await store.addComment(planId, created.participant.id, 'Hola equipo', null);
      await store.addComment(planId, friend.participant.id, 'Nos vemos', '2026-12-20');
      await store.setRsvp(planId, created.participant.id, 'going', 1, 'Con postre');
      const pollId = await store.createSubPoll(
        planId,
        'place',
        '¿Restaurante?',
        [
          { title: 'La Taberna', estimatedCost: '25€' },
          { title: 'El Asador', estimatedCost: '30€' },
        ],
        created.participant.id
      );
      const preSnap = await store.getPlanSnapshotBySlug(slug);
      const optId = preSnap!.subPolls[0].options[0].id;
      await store.toggleSubPollVote(planId, pollId, optId, friend.participant.id);
      await store.addChecklistItem(planId, 'Reservar mesa', created.participant.id, created.participant.id);
      const rideId = await store.addCarpoolRide(planId, created.participant.id, 'Centro', 3, '20:00', '');
      await store.toggleCarpoolSeat(planId, rideId, friend.participant.id);

      // Reset spy and call getPlanSnapshotBySlug ONCE
      querySpy.mockClear();
      const snapshot = await store.getPlanSnapshotBySlug(slug, {
        viewerParticipantId: created.participant.id,
      });

      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(snapshot).not.toBeNull();
      expect(snapshot!.plan.slug).toBe(slug);
      expect(snapshot!.participants.map((p) => p.name)).toEqual(['Ana', 'Bruno']);
      // Availabilities never had an ORDER BY (neither SQLite nor the 12-query PG version): compare as a set
      expect(snapshot!.availabilities.map((a) => `${a.date}:${a.slot}`).sort()).toEqual([
        '2026-12-19:lunch',
        '2026-12-20:dinner',
      ]);
      expect(snapshot!.pollOptions.map((o) => `${o.date}:${o.slot}`)).toEqual([
        '2026-12-19:lunch',
        '2026-12-20:dinner',
      ]);
      // Blind voting: Ana only sees her own vote while voting is open
      expect(snapshot!.votes).toHaveLength(1);
      expect(snapshot!.votes[0].participantId).toBe(created.participant.id);
      expect(snapshot!.votes[0].slot).toBe('dinner');
      expect(snapshot!.blindVoteStats).toEqual({
        hidden: true,
        totalVotes: 2,
        votersCount: 2,
      });
      expect(snapshot!.comments).toHaveLength(2);
      expect(snapshot!.rsvps).toHaveLength(1);
      expect(snapshot!.subPolls).toHaveLength(1);
      expect(snapshot!.subPolls[0].options).toHaveLength(2);
      expect(snapshot!.subPolls[0].options[0].voterIds).toEqual([friend.participant.id]);
      expect(snapshot!.checklist).toHaveLength(1);
      expect(snapshot!.carpools).toHaveLength(1);
      expect(snapshot!.carpools[0].passengerIds).toEqual([friend.participant.id]);
    } finally {
      await store.close();
    }
  }, 30000);
});

describe('Non-destructive online migrations from v2 schema with existing rows', () => {
  it('migrates an existing v2 SQLite database preserving all rows, legacy tokens, and enabling slot voting', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shalendar-3b-v2-'));
    const dbFile = path.join(tmpDir, 'legacy-v2.sqlite');
    try {
      const raw = new DatabaseSync(dbFile);
      // Exact v2 SQLite schema as shipped before Oleada 3B (HEAD:server/db.ts initSchema)
      raw.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE plans (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          emoji TEXT NOT NULL DEFAULT '🍕',
          start_month TEXT NOT NULL,
          end_month TEXT NOT NULL,
          max_votes_per_user INTEGER NOT NULL DEFAULT 3,
          voting_open INTEGER NOT NULL DEFAULT 1,
          voting_deadline TEXT,
          blind_voting INTEGER NOT NULL DEFAULT 0,
          granularity TEXT NOT NULL DEFAULT 'day',
          enabled_slots TEXT NOT NULL DEFAULT '[]',
          duration_days INTEGER NOT NULL DEFAULT 1,
          holiday_country TEXT NOT NULL DEFAULT 'ES',
          required_participant_ids TEXT NOT NULL DEFAULT '[]',
          confirmed_date TEXT,
          confirmed_end_date TEXT,
          confirmed_time TEXT,
          confirmed_duration_minutes INTEGER NOT NULL DEFAULT 180,
          confirmed_timezone TEXT,
          is_demo INTEGER NOT NULL DEFAULT 0,
          visibility TEXT NOT NULL DEFAULT 'unlisted',
          retention_policy TEXT NOT NULL DEFAULT 'ephemeral_after_event',
          retention_days INTEGER NOT NULL DEFAULT 30,
          last_activity_at TEXT,
          expires_at TEXT,
          admin_token TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE participants (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          avatar_color TEXT NOT NULL,
          avatar_emoji TEXT NOT NULL,
          is_organizer INTEGER NOT NULL DEFAULT 0,
          participant_token TEXT NOT NULL DEFAULT '',
          pin_hash TEXT,
          created_at TEXT NOT NULL,
          UNIQUE(plan_id, name COLLATE NOCASE)
        );
        CREATE TABLE availabilities (
          plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
          participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
          date TEXT NOT NULL,
          slot TEXT NOT NULL DEFAULT 'all' CHECK(slot IN ('all', 'morning', 'afternoon', 'evening', 'breakfast', 'lunch', 'snack', 'dinner')),
          status TEXT NOT NULL CHECK(status IN ('yes', 'maybe', 'no')),
          note TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL,
          PRIMARY KEY (plan_id, participant_id, date, slot)
        );
        CREATE TABLE poll_options (
          plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
          date TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          proposed_by TEXT REFERENCES participants(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (plan_id, date)
        );
        CREATE TABLE votes (
          plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
          participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
          date TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (plan_id, participant_id, date)
        );
        CREATE INDEX idx_avail_plan ON availabilities(plan_id);
        CREATE INDEX idx_votes_plan ON votes(plan_id);
      `);

      const now = new Date().toISOString();
      raw
        .prepare(
          `INSERT INTO plans (id, slug, title, start_month, end_month, granularity, enabled_slots, admin_token, last_activity_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run('p1', 'cena-legacy', 'Cena Legacy', '2026-12', '2026-12', 'meals', '["lunch","dinner"]', hashToken('admin-1'), now, now);
      raw
        .prepare(
          `INSERT INTO participants (id, plan_id, name, avatar_color, avatar_emoji, is_organizer, participant_token, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run('u1', 'p1', 'Marta', '#0D9488', '🦊', 'legacy-marta-token', now);
      raw
        .prepare('INSERT INTO poll_options (plan_id, date, label, proposed_by, created_at) VALUES (?, ?, ?, ?, ?)')
        .run('p1', '2026-12-18', 'Propuesta v2', 'u1', now);
      raw
        .prepare('INSERT INTO votes (plan_id, participant_id, date, created_at) VALUES (?, ?, ?, ?)')
        .run('p1', 'u1', '2026-12-18', now);
      raw.close();

      // Open with upgraded ShalendarDB -> online migration preserves all rows
      const upgraded = new ShalendarDB(dbFile);
      try {
        const snap = upgraded.getPlanSnapshotBySlug('cena-legacy')!;
        expect(snap).toBeTruthy();
        expect(snap.pollOptions).toHaveLength(1);
        expect(snap.pollOptions[0].date).toBe('2026-12-18');
        expect(snap.pollOptions[0].slot).toBe('all');
        expect(snap.votes).toHaveLength(1);
        expect(snap.votes[0].slot).toBe('all');

        // Legacy plaintext token still authenticates, now through the backfilled hash index
        expect(upgraded.getParticipantByToken('p1', 'legacy-marta-token')?.id).toBe('u1');
        expect(upgraded.verifyParticipantToken('p1', 'u1', 'legacy-marta-token')).toBe(true);
        const tokenRow = (upgraded as any).db
          .prepare('SELECT participant_token, participant_token_hash FROM participants WHERE id = ?')
          .get('u1') as { participant_token: string; participant_token_hash: string | null };
        expect(tokenRow.participant_token_hash).toBe(hashToken('legacy-marta-token'));
        // Non-destructive: plaintext kept so a rollback to v2 code keeps working
        expect(tokenRow.participant_token).toBe('legacy-marta-token');

        // New (date, slot) nominations, votes, and confirmedSlot work on migrated DB
        upgraded.nominateDate('p1', '2026-12-18', 'Comida', 'u1', 'lunch');
        upgraded.nominateDate('p1', '2026-12-18', 'Cena', 'u1', 'dinner');
        upgraded.toggleVote('p1', 'u1', '2026-12-18', 'dinner');
        upgraded.updatePlanSettings('cena-legacy', {
          confirmedDate: '2026-12-18',
          confirmedSlot: 'dinner',
        });

        const after = upgraded.getPlanSnapshotBySlug('cena-legacy')!;
        expect(after.pollOptions.map((o) => o.slot).sort()).toEqual(['all', 'dinner', 'lunch']);
        expect(after.votes.map((v) => v.slot).sort()).toEqual(['all', 'dinner']);
        expect(after.plan.confirmedSlot).toBe('dinner');
      } finally {
        upgraded.close();
      }
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Windows SQLite WAL handle may linger briefly
      }
    }
  });

  it('migrates an existing v2 PostgreSQL database via 003_oleada_3b.sql idempotently without losing rows', async () => {
    const pg = new PGlite();
    const pool = createPGlitePool(pg);
    try {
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

      // Seed existing v2 production rows BEFORE running 003_oleada_3b.sql
      await pg.query(
        `INSERT INTO plans (id, slug, title, start_month, end_month, granularity, enabled_slots, admin_token_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
        ['p-pg', 'pg-legacy', 'PG Legacy Plan', '2026-12', '2026-12', 'meals', '["lunch","dinner"]', hashToken('adm')]
      );
      await pg.query(
        `INSERT INTO participants (id, plan_id, name, avatar_color, avatar_emoji, is_organizer, participant_token)
         VALUES ($1, $2, $3, $4, $5, true, $6)`,
        ['u-pg', 'p-pg', 'Elena', '#0D9488', '🦊', 'pg-legacy-token-plain']
      );
      await pg.query(
        `INSERT INTO poll_options (plan_id, date, label, proposed_by) VALUES ($1, $2, $3, $4)`,
        ['p-pg', '2026-12-19', 'Legacy PG Option', 'u-pg']
      );
      await pg.query(
        `INSERT INTO votes (plan_id, participant_id, date) VALUES ($1, $2, $3)`,
        ['p-pg', 'u-pg', '2026-12-19']
      );

      const migration003 = fs.readFileSync(
        new URL('../server/persistence/migrations/003_oleada_3b.sql', import.meta.url),
        'utf8'
      );
      // Run twice to guarantee full idempotency
      await pg.exec(migration003);
      await pg.exec(migration003);

      const store = new PostgresShalendarStore(pool, loadPersistenceConfig({}));
      const snap = (await store.getPlanSnapshotBySlug('pg-legacy'))!;
      expect(snap.pollOptions).toHaveLength(1);
      expect(snap.pollOptions[0].slot).toBe('all');
      expect(snap.votes).toHaveLength(1);
      expect(snap.votes[0].slot).toBe('all');

      // 003 backfills the SHA-256 hash in SQL exactly like hashToken(), keeping the plaintext column
      const pgTokenRow = (
        await pg.query<{ participant_token: string; participant_token_hash: string | null }>(
          'SELECT participant_token, participant_token_hash FROM participants WHERE id = $1',
          ['u-pg']
        )
      ).rows[0];
      expect(pgTokenRow.participant_token_hash).toBe(hashToken('pg-legacy-token-plain'));
      expect(pgTokenRow.participant_token).toBe('pg-legacy-token-plain');

      // Legacy token authenticates (via the hash index)
      expect((await store.getParticipantByToken('p-pg', 'pg-legacy-token-plain'))?.id).toBe('u-pg');
      expect(await store.verifyParticipantToken('p-pg', 'u-pg', 'pg-legacy-token-plain')).toBe(true);

      // Slot-scoped operations work after upgrade
      await store.nominateDate('p-pg', '2026-12-19', 'Cena', 'u-pg', 'dinner');
      await store.toggleVote('p-pg', 'u-pg', '2026-12-19', 'dinner');
      await store.updatePlanSettings('pg-legacy', {
        confirmedDate: '2026-12-19',
        confirmedSlot: 'dinner',
      });
      const after = (await store.getPlanSnapshotBySlug('pg-legacy'))!;
      expect(after.pollOptions.map((o) => o.slot).sort()).toEqual(['all', 'dinner']);
      expect(after.votes.map((v) => v.slot).sort()).toEqual(['all', 'dinner']);
      expect(after.plan.confirmedSlot).toBe('dinner');
    } finally {
      await pg.close();
    }
  }, 30000);
});

describe('Northflank persistence auto-detection', () => {
  it('auto-detects NF_*_POSTGRES_URI and NF_*_DATABASE_URL when standard env vars are absent', () => {
    const cfg1 = loadPersistenceConfig({
      NF_SHALENDAR_POSTGRES_URI: 'postgresql://user:pass@pg.internal:5432/shalendar',
    });
    expect(cfg1.databaseUrlSource).toBe('NF_SHALENDAR_POSTGRES_URI');
    expect(cfg1.databaseUrl).toBe('postgresql://user:pass@pg.internal:5432/shalendar');

    const cfg2 = loadPersistenceConfig({
      NF_PRIMARY_DATABASE_URL: 'postgres://user:pass@pg.internal:5432/shalendar',
    });
    expect(cfg2.databaseUrlSource).toBe('NF_PRIMARY_DATABASE_URL');
    expect(cfg2.databaseUrl).toBe('postgres://user:pass@pg.internal:5432/shalendar');

    // Standard DATABASE_URL takes precedence over NF_* fallback
    const cfg3 = loadPersistenceConfig({
      DATABASE_URL: 'postgresql://std@host:5432/db',
      NF_SHALENDAR_POSTGRES_URI: 'postgresql://nf@host:5432/db',
    });
    expect(cfg3.databaseUrlSource).toBe('DATABASE_URL');
    expect(cfg3.databaseUrl).toBe('postgresql://std@host:5432/db');

    // Unresolved Northflank placeholder is ignored and reported cleanly
    const cfg4 = loadPersistenceConfig({
      NF_DB_POSTGRES_URI: '${NF_DB_POSTGRES_URI}',
    });
    expect(cfg4.databaseUrl).toBe('');
    expect(cfg4.databaseUrlSource).toBeNull();
    expect(cfg4.unresolvedDatabaseUrlVars).toContain('NF_DB_POSTGRES_URI');

    // A real Northflank addon also injects JDBC and public EXTERNAL URIs: the internal one must win
    const cfg5 = loadPersistenceConfig({
      NF_SHALENDAR_DB_JDBC_POSTGRES_URI: 'jdbc:postgresql://pg.internal:5432/shalendar',
      NF_SHALENDAR_DB_EXTERNAL_POSTGRES_URI: 'postgresql://user:pass@public.example:5432/shalendar',
      NF_SHALENDAR_DB_POSTGRES_URI: 'postgresql://user:pass@pg.internal:5432/shalendar',
    });
    expect(cfg5.databaseUrlSource).toBe('NF_SHALENDAR_DB_POSTGRES_URI');
    expect(cfg5.databaseUrl).toBe('postgresql://user:pass@pg.internal:5432/shalendar');

    // Only a JDBC URI available: never hand it to node-pg (falls back to SQLite path instead)
    const cfg6 = loadPersistenceConfig({
      NF_SHALENDAR_DB_JDBC_POSTGRES_URI: 'jdbc:postgresql://pg.internal:5432/shalendar',
    });
    expect(cfg6.databaseUrl).toBe('');
    expect(cfg6.databaseUrlSource).toBeNull();
  });
});
