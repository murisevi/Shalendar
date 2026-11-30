import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import { z } from 'zod';
import { calendarDateSchema, calendarMonthSchema, clockTimeSchema, timezoneSchema, deadlineSchema, profilePinSchema, externalUrlSchema, ValidationError } from './validation.js';
import type { ShalendarDB } from './db.js';
import { PlanEventHub } from './events.js';
import type { ShalendarStore } from './store.js';
import { asShalendarStore } from './persistence/sqlite-store.js';
import { PlanExpiredError } from './persistence/repository.js';
import { InMemoryRateLimiter, StreamTicketStore } from './persistence/security.js';
import { buildOgSvg, renderOgPng, type OgCardParams } from './og-image.js';
import type { PlanSnapshot } from '../shared/types.js';
import {
  computeDaySummaries,
  formatDateLong,
  formatDateRange,
  getSlotMeta,
  isSpecificSlot,
  isVotingEffectivelyOpen,
  rankVotingCandidates,
} from '../shared/dates.js';
import { localizeServerError, resolveRequestLanguage } from './i18n.js';

const retentionPolicyEnum = z.enum([
  'ephemeral_after_event',
  'fixed_ttl',
  'sliding_inactivity',
  'persistent',
]);

const granularityEnum = z.enum(['day', 'slots', 'meals']);
const specificSlotEnum = z.enum([
  'morning',
  'afternoon',
  'evening',
  'breakfast',
  'lunch',
  'snack',
  'dinner',
]);
const availabilitySlotEnum = z.enum([
  'all',
  'morning',
  'afternoon',
  'evening',
  'breakfast',
  'lunch',
  'snack',
  'dinner',
]);

const createPlanSchema = z.object({
  title: z.string().trim().min(2, 'Escribe un título de al menos 2 caracteres').max(80),
  description: z.string().trim().max(400).optional(),
  location: z.string().trim().max(120).optional(),
  emoji: z.string().trim().min(1).max(8).optional(),
  organizerName: z.string().trim().min(1, 'Escribe tu nombre').max(32),
  organizerColor: z.string().trim().max(24).optional(),
  organizerEmoji: z.string().trim().max(8).optional(),
  organizerPin: z.string().trim().min(4).max(12).optional(),
  startMonth: calendarMonthSchema.optional(),
  endMonth: calendarMonthSchema.optional(),
  maxVotesPerUser: z.number().int().min(0).max(20).optional(),
  granularity: granularityEnum.optional(),
  enabledSlots: z.array(specificSlotEnum).max(7).optional(),
  durationDays: z.number().int().min(1).max(7).optional(),
  votingDeadline: deadlineSchema.nullable().optional(),
  blindVoting: z.boolean().optional(),
  holidayCountry: z.enum(['ES', 'MX', 'AR', 'CO', 'US', 'none']).optional(),
  retentionPolicy: retentionPolicyEnum.optional(),
  retentionDays: z.number().int().min(0).max(365).optional(),
});

const lookupPlansSchema = z.object({
  slugs: z.array(z.string().min(1).max(80)).max(20),
});

const extendExpirationSchema = z.object({
  extraDays: z.number().int().min(1).max(365).optional(),
});

const joinPlanSchema = z.object({
  name: z.string().trim().min(1, 'Escribe tu nombre').max(32),
  avatarColor: z.string().trim().max(24).optional(),
  avatarEmoji: z.string().trim().max(8).optional(),
  pin: z.string().trim().min(4).max(12).optional(),
});

const claimParticipantSchema = z.object({
  name: z.string().trim().min(1).max(32),
  pin: z.string().trim().min(4).max(12),
});

const updateParticipantSchema = z.object({
  name: z.string().trim().min(1).max(32).optional(),
  avatarColor: z.string().trim().max(24).optional(),
  avatarEmoji: z.string().trim().max(8).optional(),
  pin: profilePinSchema.optional(),
});

const availabilityBatchSchema = z.object({
  participantId: z.string().min(1),
  changes: z
    .array(
      z.object({
        date: calendarDateSchema,
        slot: availabilitySlotEnum.optional(),
        status: z.enum(['yes', 'maybe', 'no']).nullable(),
        note: z.string().max(160).optional(),
      })
    )
    .min(1)
    .max(240),
});

const toggleVoteSchema = z.object({
  participantId: z.string().min(1),
  date: calendarDateSchema,
  slot: availabilitySlotEnum.optional(),
});

const nominateDateSchema = z.object({
  participantId: z.string().min(1).optional(),
  date: calendarDateSchema,
  slot: availabilitySlotEnum.optional(),
  label: z.string().trim().max(80).optional(),
});

const addCommentSchema = z.object({
  participantId: z.string().min(1),
  date: calendarDateSchema.nullable().optional(),
  body: z.string().trim().min(1, 'Escribe un mensaje').max(320),
});

const updateSettingsSchema = z.object({
  title: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(400).optional(),
  location: z.string().trim().max(120).optional(),
  emoji: z.string().trim().min(1).max(8).optional(),
  startMonth: calendarMonthSchema.optional(),
  endMonth: calendarMonthSchema.optional(),
  maxVotesPerUser: z.number().int().min(0).max(20).optional(),
  votingOpen: z.boolean().optional(),
  votingDeadline: deadlineSchema.nullable().optional(),
  blindVoting: z.boolean().optional(),
  granularity: granularityEnum.optional(),
  enabledSlots: z.array(specificSlotEnum).max(7).optional(),
  durationDays: z.number().int().min(1).max(7).optional(),
  holidayCountry: z.enum(['ES', 'MX', 'AR', 'CO', 'US', 'none']).optional(),
  requiredParticipantIds: z.array(z.string().min(1)).max(30).optional(),
  confirmedDate: calendarDateSchema.nullable().optional(),
  confirmedEndDate: calendarDateSchema.nullable().optional(),
  confirmedSlot: specificSlotEnum.nullable().optional(),
  confirmedTime: clockTimeSchema.nullable().optional(),
  confirmedDurationMinutes: z.number().int().min(30).max(1440).optional(),
  confirmedTimezone: timezoneSchema.nullable().optional(),
  retentionPolicy: retentionPolicyEnum.optional(),
  retentionDays: z.number().int().min(0).max(365).optional(),
});

const setRsvpSchema = z.object({
  participantId: z.string().min(1),
  status: z.enum(['going', 'maybe', 'not_going']),
  guestsCount: z.number().int().min(0).max(10).optional(),
  note: z.string().max(180).optional(),
});

const createSubPollSchema = z.object({
  participantId: z.string().min(1).optional(),
  category: z.enum(['place', 'activity', 'other']),
  question: z.string().trim().min(2, 'Escribe una pregunta').max(120),
  initialOptions: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(100),
        url: externalUrlSchema.optional(),
        estimatedCost: z.string().trim().max(32).optional(),
      })
    )
    .max(12)
    .optional(),
});

const addSubPollOptionSchema = z.object({
  participantId: z.string().min(1).optional(),
  title: z.string().trim().min(1, 'Escribe una opción').max(100),
  url: externalUrlSchema.optional(),
  estimatedCost: z.string().trim().max(32).optional(),
});

const toggleSubPollVoteSchema = z.object({
  participantId: z.string().min(1),
  optionId: z.string().min(1),
});

const setSubPollWinnerSchema = z.object({
  winnerOptionId: z.string().min(1).nullable(),
});

const addChecklistSchema = z.object({
  participantId: z.string().min(1).optional(),
  title: z.string().trim().min(1, 'Escribe un ítem').max(120),
  assignedTo: z.string().min(1).nullable().optional(),
});

const updateChecklistSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  assignedTo: z.string().min(1).nullable().optional(),
  completed: z.boolean().optional(),
});

const addCarpoolSchema = z.object({
  driverId: z.string().min(1),
  origin: z.string().trim().min(2, 'Indica desde dónde sales').max(100),
  seatsTotal: z.number().int().min(1).max(9),
  departureTime: z.string().trim().max(24).optional(),
  notes: z.string().trim().max(180).optional(),
});

const updateCarpoolSchema = z.object({
  origin: z.string().trim().min(2, 'Indica desde dónde sales').max(100).optional(),
  seatsTotal: z.number().int().min(1).max(9).optional(),
  departureTime: z.string().trim().max(24).optional(),
  notes: z.string().trim().max(180).optional(),
});

const toggleCarpoolSeatSchema = z.object({
  participantId: z.string().min(1),
});

export interface CreateAppOptions {
  purgeCronSecret?: string | null;
  maxPlansPerHourPerIp?: number;
  maxPinClaimsPerWindow?: number;
  maxWritesPerMinutePerIp?: number;
  maxLookupsPerMinutePerIp?: number;
  maxParticipantsPerPlan?: number;
  maxCommentsPerPlan?: number;
  maxSubPollsPerPlan?: number;
  maxSubPollOptionsPerPoll?: number;
  maxChecklistItemsPerPlan?: number;
  maxCarpoolsPerPlan?: number;
  maxSsePerIp?: number;
  maxSsePerPlan?: number;
  streamTicketTtlMs?: number;
  trustProxy?: boolean;
  trustProxyHops?: number;
  persistentStorage?: boolean;
}

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function resolvePublicOrigin(req: {
  url: string;
  header: (k: string) => string | undefined;
}): string {
  const parsed = new URL(req.url);
  const rawProto = req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const proto = rawProto === 'https' || rawProto === 'http' ? rawProto : parsed.protocol.replace(/:$/, '');
  const rawHost = req.header('x-forwarded-host')?.split(',')[0]?.trim() || req.header('host')?.trim() || parsed.host;
  return `${proto}://${rawHost}`;
}

function maskPlanSnapshotForViewer(
  fullSnapshot: PlanSnapshot,
  viewerParticipantId: string | null,
  onlineParticipantIds?: string[]
): PlanSnapshot {
  const { plan, votes: allVotes } = fullSnapshot;
  const hideVotes = plan.blindVoting && isVotingEffectivelyOpen(plan) && !plan.confirmedDate;
  const votes = hideVotes
    ? allVotes.filter((v) => viewerParticipantId !== null && v.participantId === viewerParticipantId)
    : allVotes;
  const blindVoteStats = hideVotes
    ? {
        totalVotes: allVotes.length,
        votersCount: new Set(allVotes.map((v) => v.participantId)).size,
        hidden: true,
      }
    : undefined;

  const masked: PlanSnapshot = {
    ...fullSnapshot,
    votes,
    ...(onlineParticipantIds ? { onlineParticipantIds } : {}),
  };
  if (blindVoteStats) {
    masked.blindVoteStats = blindVoteStats;
  } else {
    delete masked.blindVoteStats;
  }
  return masked;
}

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildPlanOgParams(snapshot: PlanSnapshot, lang: 'es' | 'en'): OgCardParams {
  const isEn = lang === 'en';
  const { plan, participants } = snapshot;
  const summaries = computeDaySummaries({
    participants: snapshot.participants,
    availabilities: snapshot.availabilities,
    votes: snapshot.votes,
    pollOptions: snapshot.pollOptions,
    granularity: plan.granularity,
    enabledSlots: plan.enabledSlots,
    requiredParticipantIds: plan.requiredParticipantIds,
  });
  const top = rankVotingCandidates({
    summaries,
    participants: snapshot.participants,
    votes: snapshot.votes,
    pollOptions: snapshot.pollOptions,
    granularity: plan.granularity,
    enabledSlots: plan.enabledSlots,
    requiredParticipantIds: plan.requiredParticipantIds,
    limit: 1,
    mode: 'smart',
  })[0];

  let subtitle = isEn
    ? `${participants.length} ${participants.length === 1 ? 'person joined' : 'people joined'} · Mark your days`
    : `${participants.length} ${participants.length === 1 ? 'persona apuntada' : 'personas apuntadas'} · Marca tus días`;
  let badge = isEn ? 'SHALENDAR · LIVE' : 'SHALENDAR · EN DIRECTO';
  if (plan.confirmedDate) {
    badge = isEn ? 'DATE CONFIRMED!' : '¡FECHA CONFIRMADA!';
    const dateStr = plan.confirmedEndDate
      ? formatDateRange(plan.confirmedDate, plan.confirmedEndDate, lang)
      : formatDateLong(plan.confirmedDate, lang);
    const slotPart = plan.confirmedSlot ? ` · ${getSlotMeta(plan.confirmedSlot, lang).label}` : '';
    subtitle = `${dateStr}${slotPart}${plan.confirmedTime ? ` · ${plan.confirmedTime}` : ''}`;
  } else if (top) {
    const slotPart = isSpecificSlot(top.slot) ? ` · ${getSlotMeta(top.slot, lang).label}` : '';
    subtitle = isEn
      ? `Best day: ${formatDateLong(top.date, lang)}${slotPart} (${top.yes.length}/${participants.length} available)`
      : `Mejor día: ${formatDateLong(top.date, lang)}${slotPart} (${top.yes.length}/${participants.length} pueden)`;
  }

  return {
    emoji: plan.emoji,
    title: plan.title,
    location: plan.location,
    subtitle,
    badge,
    footer: isEn ? 'Shalendar · Collaborative calendar' : 'Shalendar · Calendario colaborativo',
    confirmed: Boolean(plan.confirmedDate),
  };
}

const APP_HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

function getClientIp(
  c: {
    req: { header: (k: string) => string | undefined };
    env?: unknown;
  },
  proxyConfig: { trustProxy: boolean; trustProxyHops: number }
): string {
  if (proxyConfig.trustProxy) {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      const parts = xff
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0) {
        // Select the rightmost trusted proxy hop so client-spoofed X-Forwarded-For prefixes are ignored.
        const idx = Math.max(0, parts.length - Math.max(1, proxyConfig.trustProxyHops));
        return parts[idx];
      }
    }
    const realIp = c.req.header('x-real-ip')?.trim();
    if (realIp) return realIp;
  }
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  const socketIp = incoming?.socket?.remoteAddress?.trim();
  return socketIp || 'local';
}

export function createApp(
  dbOrStore: ShalendarStore | ShalendarDB,
  hub = new PlanEventHub(),
  staticDir?: string,
  options: CreateAppOptions = {}
) {
  const store = asShalendarStore(dbOrStore);
  const app = new Hono();
  const proxyConfig = {
    trustProxy: options.trustProxy ?? process.env.TRUST_PROXY !== 'false',
    trustProxyHops: Math.max(1, options.trustProxyHops ?? (Number(process.env.TRUST_PROXY_HOPS) || 1)),
  };
  const quotas = {
    maxParticipantsPerPlan: options.maxParticipantsPerPlan ?? 100,
    maxCommentsPerPlan: options.maxCommentsPerPlan ?? 250,
    maxSubPollsPerPlan: options.maxSubPollsPerPlan ?? 25,
    maxSubPollOptionsPerPoll: options.maxSubPollOptionsPerPoll ?? 40,
    maxChecklistItemsPerPlan: options.maxChecklistItemsPerPlan ?? 100,
    maxCarpoolsPerPlan: options.maxCarpoolsPerPlan ?? 40,
    maxSsePerIp: options.maxSsePerIp ?? 20,
    maxSsePerPlan: options.maxSsePerPlan ?? 120,
  };
  const planCreationLimiter = new InMemoryRateLimiter(
    options.maxPlansPerHourPerIp ?? 30,
    60 * 60 * 1000
  );
  const pinClaimLimiter = new InMemoryRateLimiter(
    options.maxPinClaimsPerWindow ?? 30,
    15 * 60 * 1000
  );
  const writeLimiter = new InMemoryRateLimiter(
    options.maxWritesPerMinutePerIp ?? 180,
    60 * 1000
  );
  const lookupLimiter = new InMemoryRateLimiter(
    options.maxLookupsPerMinutePerIp ?? 60,
    60 * 1000
  );
  const streamTickets = new StreamTicketStore(options.streamTicketTtlMs ?? 30_000);

  // Baseline HTTP security headers across all routes (protects unlisted capability URLs from Referer leakage)
  app.use('*', async (c, next) => {
    await next();
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
  });

  // Global error mapping (including 410 Gone for expired ephemeral plans)
  app.onError((err, c) => {
    const lang = resolveRequestLanguage(c.req);
    if (err instanceof PlanExpiredError) {
      return c.json({ error: localizeServerError(err.message, lang), expired: true }, 410);
    }
    if (err instanceof ValidationError) return c.json({ error: localizeServerError(err.message, lang) }, 400);
    console.error('[shalendar:api]', err);
    return c.json({ error: localizeServerError('Error interno del servidor', lang) }, 500);
  });

  // Rate limit mutating API calls on existing plans per client IP
  app.use('/api/plans/:slug/*', async (c, next) => {
    const method = c.req.method;
    if (
      (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') &&
      !c.req.path.endsWith('/participants/claim')
    ) {
      const limit = writeLimiter.check(getClientIp(c, proxyConfig));
      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSeconds));
        const lang = resolveRequestLanguage(c.req);
        return c.json(
          {
            error: localizeServerError(
              'Demasiadas peticiones en poco tiempo. Espera unos segundos.',
              lang
            ),
          },
          429
        );
      }
    }
    await next();
  });

  // Prevent search engines from indexing private plan URLs or API responses,
  // and automatically localize JSON error messages based on X-Language / Accept-Language.
  app.use('/api/plans/*', async (c, next) => {
    await next();
    c.header('X-Robots-Tag', 'noindex, nofollow');
    const lang = resolveRequestLanguage(c.req);
    if (lang === 'en' && c.res.status >= 400) {
      const ct = c.res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        try {
          const data = (await c.res.clone().json()) as { error?: string };
          if (typeof data.error === 'string') {
            const localized = localizeServerError(data.error, lang);
            if (localized !== data.error) {
              const headers = new Headers(c.res.headers);
              headers.delete('content-length');
              c.res = new Response(JSON.stringify({ ...data, error: localized }), {
                status: c.res.status,
                headers,
              });
            }
          }
        } catch {
          // Keep original response if body is not valid JSON
        }
      }
    }
  });

  const getViewerId = async (
    c: { req: { header: (k: string) => string | undefined } },
    planId: string
  ): Promise<string | null> => {
    const token = c.req.header('x-participant-token');
    if (token) {
      const p = await store.getParticipantByToken(planId, token);
      if (p) return p.id;
    }
    return null;
  };

  const getAuthorId = async (
    c: { req: { header: (key: string) => string | undefined } },
    planId: string,
    claimedId?: string
  ): Promise<string | null> => {
    const token = c.req.header('x-participant-token');
    const participant = token ? await store.getParticipantByToken(planId, token) : null;
    return participant && (!claimedId || claimedId === participant.id) ? participant.id : null;
  };

  const broadcast = async (slug: string, viewerParticipantId: string | null = null) => {
    const onlineParticipantIds = hub.getOnlineParticipantIds(slug);
    const fullSnapshot = await store.getPlanSnapshotBySlug(slug, {
      includeAllVotes: true,
      onlineParticipantIds,
    });
    if (fullSnapshot) {
      hub.notifyUpdate(slug, fullSnapshot);
      return maskPlanSnapshotForViewer(fullSnapshot, viewerParticipantId, onlineParticipantIds);
    }
    hub.notifyUpdate(slug);
    return null;
  };

  // Readiness & liveness healthcheck (verifies DB connectivity for Northflank / Docker)
  app.get('/api/health', async (c) => {
    const health = await store.checkHealth();
    const persistentStorage =
      options.persistentStorage !== undefined
        ? options.persistentStorage
        : health.driver === 'postgres';
    return c.json(
      {
        ok: health.ok,
        driver: health.driver,
        persistentStorage,
        latencyMs: health.latencyMs,
        ...(health.error ? { error: health.error } : {}),
        time: new Date().toISOString(),
      },
      health.ok ? 200 : 503
    );
  });

  // Optional internal purge trigger for external PaaS Cron Jobs (e.g. Northflank Cron)
  app.post('/api/internal/purge', async (c) => {
    const expectedSecret = options.purgeCronSecret;
    if (!expectedSecret) {
      return c.json({ error: 'Endpoint desactivado' }, 404);
    }
    const auth = c.req.header('authorization') ?? '';
    if (auth !== `Bearer ${expectedSecret}`) {
      return c.json({ error: 'No autorizado' }, 401);
    }
    const summary = await store.purgeExpiredPlans();
    return c.json(summary);
  });

  // Only returns explicitly public demo plans (never leaks private plans)
  app.get('/api/plans', async (c) => {
    return c.json({ plans: await store.listPublicPlans(6) });
  });

  // Safe batch lookup for the user's own locally remembered slugs
  app.post('/api/plans/lookup', async (c) => {
    const limit = lookupLimiter.check(getClientIp(c, proxyConfig));
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSeconds));
      return c.json(
        { error: 'Demasiadas peticiones en poco tiempo. Espera unos segundos.' },
        429
      );
    }
    const body = await c.req.json().catch(() => null);
    const parsed = lookupPlansSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Slugs inválidos' }, 400);
    }
    return c.json({ plans: await store.lookupPlansBySlugs(parsed.data.slugs) });
  });

  app.post('/api/plans', async (c) => {
    const limit = planCreationLimiter.check(getClientIp(c, proxyConfig));
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSeconds));
      return c.json(
        { error: 'Has creado demasiadas quedadas en poco tiempo. Espera unos minutos.' },
        429
      );
    }

    const body = await c.req.json().catch(() => null);
    const parsed = createPlanSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Datos inválidos' }, 400);
    }
    const created = await store.createPlan(parsed.data);
    return c.json(created, 201);
  });

  app.get('/api/plans/:slug', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) {
      return c.json({ error: 'No encontramos esa quedada' }, 404);
    }
    const viewerId = await getViewerId(c, planRow.id);
    const snapshot = await store.getPlanSnapshotBySlug(slug, {
      viewerParticipantId: viewerId,
      onlineParticipantIds: hub.getOnlineParticipantIds(slug),
    });
    return c.json(snapshot);
  });

  // Portable JSON backup download (adapts to ephemeral & persistent plans alike)
  app.get('/api/plans/:slug/export', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);
    if (!store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Solo el organizador puede descargar la copia de seguridad' }, 403);
    }
    c.header('Cache-Control', 'no-store');
    const backup = await store.exportPlanBackup(slug);
    if (!backup) {
      return c.json({ error: 'No encontramos esa quedada' }, 404);
    }
    return c.body(JSON.stringify(backup, null, 2), 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${slug.replace(/[^a-z0-9-_]/gi, '_')}-backup.json"`,
    });
  });

  // Extend expiration of an ephemeral/sliding plan (admin-protected)
  app.post('/api/plans/:slug/extend', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    if (!store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Solo el organizador puede extender la duración de esta quedada' }, 403);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = extendExpirationSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json({ error: 'Días inválidos' }, 400);
    }

    const updated = await store.extendPlanExpiration(slug, parsed.data.extraDays ?? 30);
    if (!updated) return c.json({ error: 'Quedada no encontrada' }, 404);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ plan: updated, snapshot });
  });

  // Resolve a participant session from X-Participant-Token (used for cross-device magic transfer)
  app.get('/api/plans/:slug/session', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);
    const pToken = c.req.header('x-participant-token') ?? '';
    const aToken = c.req.header('x-admin-token') ?? '';
    const participant = pToken ? await store.getParticipantByToken(planRow.id, pToken) : null;
    const isAdmin = aToken ? store.verifyAdminToken(planRow, aToken) : false;
    return c.json({ participant, isAdmin });
  });

  // Dynamic Open Graph PNG card for WhatsApp/Telegram/iMessage/X rich link previews
  app.get('/api/plans/:slug/og.png', async (c) => {
    const slug = c.req.param('slug');
    const snapshot = await store.getPlanSnapshotBySlug(slug);
    if (!snapshot) return c.text('Not found', 404);

    const lang = resolveRequestLanguage(c.req);
    const params = buildPlanOgParams(snapshot, lang);
    const png = await renderOgPng(params);

    return c.body(new Uint8Array(png), 200, {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=60',
    });
  });

  // Dynamic Open Graph SVG card (kept for backward compatibility and vector inspection)
  app.get('/api/plans/:slug/og.svg', async (c) => {
    const slug = c.req.param('slug');
    const snapshot = await store.getPlanSnapshotBySlug(slug);
    if (!snapshot) return c.text('Not found', 404);

    const lang = resolveRequestLanguage(c.req);
    const svg = buildOgSvg(buildPlanOgParams(snapshot, lang));

    return c.body(svg, 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
  });

  // Issue a short-lived, single-use ticket for authenticated EventSource SSE connections
  // so permanent participant tokens never appear in URL query strings or proxy logs.
  app.post('/api/plans/:slug/stream-ticket', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'No encontramos esa quedada' }, 404);

    const viewerId = await getViewerId(c, planRow.id);
    if (!viewerId) {
      return c.json({ error: 'Sesión de participante no válida' }, 401);
    }

    const issued = streamTickets.issue(slug, viewerId);
    c.header('Cache-Control', 'no-store');
    return c.json({
      ticket: issued.ticket,
      expiresAt: new Date(issued.expiresAt).toISOString(),
    });
  });

  app.get('/api/plans/:slug/stream', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) {
      return c.json({ error: 'No encontramos esa quedada' }, 404);
    }

    const clientIp = getClientIp(c, proxyConfig);
    if (
      hub.countByIp(clientIp) >= quotas.maxSsePerIp ||
      hub.listenerCount(slug) >= quotas.maxSsePerPlan
    ) {
      return c.json(
        {
          error:
            'Demasiadas conexiones en tiempo real activas. Cierra otras pestañas e inténtalo de nuevo.',
        },
        429
      );
    }

    // Authenticate SSE via header or single-use ticket (never via permanent token in query string)
    let viewerId = await getViewerId(c, planRow.id);
    if (!viewerId) {
      const ticket = c.req.query('ticket');
      if (ticket) {
        viewerId = streamTickets.consume(slug, ticket);
      }
    }
    const sendInitial = c.req.query('skipInitial') !== '1';

    // Disable reverse-proxy response buffering so SSE chunks flush immediately on PaaS edges
    c.header('X-Accel-Buffering', 'no');
    c.header('Cache-Control', 'no-cache, no-transform');

    return streamSSE(c, async (stream) => {
      let active = true;
      let unsubscribe: () => void = () => {};

      const closeStream = () => {
        if (!active) return;
        active = false;
        unsubscribe();
      };

      unsubscribe = hub.subscribe(slug, {
        participantId: viewerId,
        clientIp,
        onUpdate: (onlineParticipantIds, fullSnapshot) => {
          if (!active) return;
          if (fullSnapshot) {
            const masked = maskPlanSnapshotForViewer(fullSnapshot, viewerId, onlineParticipantIds);
            void stream
              .writeSSE({
                event: 'snapshot',
                data: JSON.stringify(masked),
              })
              .catch(closeStream);
            return;
          }
          void store
            .getPlanSnapshotBySlug(slug, {
              viewerParticipantId: viewerId,
              onlineParticipantIds,
            })
            .then((snap) => {
              if (!active || !snap) return;
              return stream.writeSSE({
                event: 'snapshot',
                data: JSON.stringify(snap),
              });
            })
            .catch(closeStream);
        },
        onPresence: (onlineParticipantIds) => {
          if (!active) return;
          stream
            .writeSSE({
              event: 'presence',
              data: JSON.stringify({ onlineParticipantIds }),
            })
            .catch(closeStream);
        },
      });

      stream.onAbort(closeStream);

      try {
        if (sendInitial) {
          const initial = await store.getPlanSnapshotBySlug(slug, {
            viewerParticipantId: viewerId,
            onlineParticipantIds: hub.getOnlineParticipantIds(slug),
          });
          if (initial && active) {
            await stream.writeSSE({
              event: 'snapshot',
              data: JSON.stringify(initial),
            });
          }
        } else if (active) {
          await stream.writeSSE({
            event: 'presence',
            data: JSON.stringify({ onlineParticipantIds: hub.getOnlineParticipantIds(slug) }),
          });
        }

        while (active) {
          await stream.sleep(20000);
          if (!active) break;
          await stream.writeSSE({ event: 'ping', data: 'ok' }).catch(closeStream);
        }
      } finally {
        closeStream();
      }
    });
  });

  app.post('/api/plans/:slug/participants', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = joinPlanSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Nombre inválido' }, 400);
    }

    const counts = await store.getPlanResourceCounts(planRow.id);
    if (counts.participants >= quotas.maxParticipantsPerPlan) {
      return c.json(
        { error: 'Esta quedada ha alcanzado el límite máximo de participantes.' },
        400
      );
    }

    try {
      const { participant, participantToken } = await store.addOrGetParticipant(planRow.id, {
        ...parsed.data,
        rejectDuplicate: true,
      });
      const snapshot = await broadcast(slug, participant.id);
      return c.json({ participant, participantToken, snapshot }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Ese nombre ya está en uso' },
        409
      );
    }
  });

  app.post('/api/plans/:slug/participants/claim', async (c) => {
    const slug = c.req.param('slug');
    const claimLimit = pinClaimLimiter.check(`${getClientIp(c, proxyConfig)}:${slug}`);
    if (!claimLimit.allowed) {
      c.header('Retry-After', String(claimLimit.retryAfterSeconds));
      return c.json(
        { error: 'Demasiados intentos de PIN. Espera unos minutos.' },
        429
      );
    }

    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = claimParticipantSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Introduce tu nombre y PIN (mínimo 4 caracteres)' }, 400);
    }

    try {
      const { participant, participantToken } = await store.claimParticipantByPin(
        planRow.id,
        parsed.data.name,
        parsed.data.pin
      );
      const snapshot = await store.getPlanSnapshotBySlug(slug, {
        viewerParticipantId: participant.id,
        onlineParticipantIds: hub.getOnlineParticipantIds(slug),
      });
      return c.json({ participant, participantToken, snapshot });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'No se pudo recuperar el perfil' },
        401
      );
    }
  });

  app.patch('/api/plans/:slug/participants/:participantId', async (c) => {
    const slug = c.req.param('slug');
    const participantId = c.req.param('participantId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const hasPartAuth = await store.verifyParticipantToken(
      planRow.id,
      participantId,
      c.req.header('x-participant-token'),
      planRow.isDemo
    );
    const hasAdminAuth = store.verifyAdminToken(planRow, c.req.header('x-admin-token'));
    if (!hasPartAuth && !hasAdminAuth) {
      return c.json({ error: 'No tienes permiso para editar este perfil' }, 403);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateParticipantSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Datos inválidos' }, 400);
    }

    try {
      const participant = await store.updateParticipant(planRow.id, participantId, parsed.data);
      const snapshot = await broadcast(slug, participantId);
      return c.json({ participant, snapshot });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al actualizar perfil' }, 400);
    }
  });

  app.delete('/api/plans/:slug/participants/:participantId', async (c) => {
    const slug = c.req.param('slug');
    const participantId = c.req.param('participantId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const isAdmin = store.verifyAdminToken(planRow, c.req.header('x-admin-token'));
    const isSelf = await store.verifyParticipantToken(
      planRow.id,
      participantId,
      c.req.header('x-participant-token'),
      planRow.isDemo
    );
    if (!isAdmin && !isSelf) {
      return c.json({ error: 'Solo el organizador o el propio participante puede darse de baja' }, 403);
    }

    await store.deleteParticipant(planRow.id, participantId);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot });
  });

  app.put('/api/plans/:slug/availability', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = availabilityBatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Datos inválidos' }, 400);
    }

    const hasAuth = await store.verifyParticipantToken(
      planRow.id,
      parsed.data.participantId,
      c.req.header('x-participant-token'),
      planRow.isDemo
    );
    if (!hasAuth) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    try {
      await store.setAvailabilityBatch(planRow.id, parsed.data.participantId, parsed.data.changes);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al guardar' }, 400);
    }

    const snapshot = await broadcast(slug, parsed.data.participantId);
    return c.json({ snapshot });
  });

  app.post('/api/plans/:slug/poll-options', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = nominateDateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Fecha inválida' }, 400);
    }

    const authorId = await getAuthorId(c, planRow.id, parsed.data.participantId);
    if (!authorId) return c.json({ error: 'Sesión de participante no válida' }, 403);

    await store.nominateDate(
      planRow.id,
      parsed.data.date,
      parsed.data.label ?? '',
      authorId,
      parsed.data.slot ?? 'all'
    );
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot }, 201);
  });

  app.delete('/api/plans/:slug/poll-options/:date', async (c) => {
    const slug = c.req.param('slug');
    const date = c.req.param('date');
    const rawSlot = c.req.query('slot');
    const parsedSlot = rawSlot ? availabilitySlotEnum.safeParse(rawSlot) : { success: true as const, data: 'all' as const };
    if (!parsedSlot.success) {
      return c.json({ error: 'Franja inválida' }, 400);
    }
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    if (!store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Solo el organizador puede eliminar fechas candidatas' }, 403);
    }

    await store.removePollOption(planRow.id, date, parsedSlot.data);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot });
  });

  app.post('/api/plans/:slug/votes/toggle', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = toggleVoteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Voto inválido' }, 400);
    }

    if (
      !(await store.verifyParticipantToken(
        planRow.id,
        parsed.data.participantId,
        c.req.header('x-participant-token'),
        planRow.isDemo
      ))
    ) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    try {
      const result = await store.toggleVote(
        planRow.id,
        parsed.data.participantId,
        parsed.data.date,
        parsed.data.slot ?? 'all'
      );
      const snapshot = await broadcast(slug, parsed.data.participantId);
      return c.json({ ...result, snapshot });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'No se pudo votar' }, 400);
    }
  });

  app.post('/api/plans/:slug/comments', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = addCommentSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Comentario inválido' }, 400);
    }

    if (
      !(await store.verifyParticipantToken(
        planRow.id,
        parsed.data.participantId,
        c.req.header('x-participant-token'),
        planRow.isDemo
      ))
    ) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    const counts = await store.getPlanResourceCounts(planRow.id);
    if (counts.comments >= quotas.maxCommentsPerPlan) {
      return c.json({ error: 'Esta quedada ha alcanzado el límite máximo de comentarios.' }, 400);
    }

    try {
      const comment = await store.addComment(
        planRow.id,
        parsed.data.participantId,
        parsed.data.body,
        parsed.data.date ?? null
      );
      const snapshot = await broadcast(slug, parsed.data.participantId);
      return c.json({ comment, snapshot }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al comentar' }, 400);
    }
  });

  app.delete('/api/plans/:slug/comments/:commentId', async (c) => {
    const slug = c.req.param('slug');
    const commentId = c.req.param('commentId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const viewerId = await getAuthorId(c, planRow.id);
    const isAdmin = store.verifyAdminToken(planRow, c.req.header('x-admin-token'));
    const current = await store.getPlanSnapshotBySlug(slug);
    const comment = current?.comments.find((entry) => entry.id === commentId);
    if (!isAdmin && (!viewerId || comment?.participantId !== viewerId)) {
      return c.json({ error: 'Solo el autor o el organizador puede borrar este comentario' }, 403);
    }
    if (!comment) return c.json({ error: 'Comentario no encontrado' }, 404);

    await store.deleteComment(planRow.id, commentId);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot });
  });

  // ---- RSVP ----
  app.put('/api/plans/:slug/rsvp', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = setRsvpSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'RSVP inválido' }, 400);
    }

    if (
      !(await store.verifyParticipantToken(
        planRow.id,
        parsed.data.participantId,
        c.req.header('x-participant-token'),
        planRow.isDemo
      ))
    ) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    try {
      await store.setRsvp(
        planRow.id,
        parsed.data.participantId,
        parsed.data.status,
        parsed.data.guestsCount ?? 0,
        parsed.data.note ?? ''
      );
      const snapshot = await broadcast(slug, parsed.data.participantId);
      return c.json({ snapshot });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Error al guardar asistencia' },
        400
      );
    }
  });

  // ---- Sub-Polls (Where / What) ----
  app.post('/api/plans/:slug/sub-polls', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = createSubPollSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Encuesta inválida' }, 400);
    }

    const authorId = await getAuthorId(c, planRow.id, parsed.data.participantId);
    if (!authorId) return c.json({ error: 'Sesión de participante no válida' }, 403);

    const counts = await store.getPlanResourceCounts(planRow.id);
    if (counts.subPolls >= quotas.maxSubPollsPerPlan) {
      return c.json({ error: 'Esta quedada ha alcanzado el límite máximo de encuestas.' }, 400);
    }

    const pollId = await store.createSubPoll(
      planRow.id,
      parsed.data.category,
      parsed.data.question,
      parsed.data.initialOptions ?? [],
      authorId
    );
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ pollId, snapshot }, 201);
  });

  app.post('/api/plans/:slug/sub-polls/:pollId/options', async (c) => {
    const slug = c.req.param('slug');
    const pollId = c.req.param('pollId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = addSubPollOptionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Opción inválida' }, 400);
    }

    const authorId = await getAuthorId(c, planRow.id, parsed.data.participantId);
    if (!authorId) return c.json({ error: 'Sesión de participante no válida' }, 403);

    const optCount = await store.countSubPollOptions(planRow.id, pollId);
    if (optCount >= quotas.maxSubPollOptionsPerPoll) {
      return c.json({ error: 'Esta encuesta ha alcanzado el límite máximo de opciones.' }, 400);
    }

    try {
      const optionId = await store.addSubPollOption(
        planRow.id,
        pollId,
        parsed.data.title,
        parsed.data.url ?? '',
        parsed.data.estimatedCost ?? '',
        authorId
      );
      const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
      return c.json({ optionId, snapshot }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al añadir opción' }, 400);
    }
  });

  app.post('/api/plans/:slug/sub-polls/:pollId/vote', async (c) => {
    const slug = c.req.param('slug');
    const pollId = c.req.param('pollId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = toggleSubPollVoteSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Voto inválido' }, 400);
    }

    if (
      !(await store.verifyParticipantToken(
        planRow.id,
        parsed.data.participantId,
        c.req.header('x-participant-token'),
        planRow.isDemo
      ))
    ) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    try {
      const result = await store.toggleSubPollVote(
        planRow.id,
        pollId,
        parsed.data.optionId,
        parsed.data.participantId
      );
      const snapshot = await broadcast(slug, parsed.data.participantId);
      return c.json({ ...result, snapshot });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al votar' }, 400);
    }
  });

  app.patch('/api/plans/:slug/sub-polls/:pollId', async (c) => {
    const slug = c.req.param('slug');
    const pollId = c.req.param('pollId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    if (!store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Solo el organizador puede elegir la opción ganadora' }, 403);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = setSubPollWinnerSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Datos inválidos' }, 400);

    await store.setSubPollWinner(planRow.id, pollId, parsed.data.winnerOptionId);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot });
  });

  app.delete('/api/plans/:slug/sub-polls/:pollId', async (c) => {
    const slug = c.req.param('slug');
    const pollId = c.req.param('pollId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    if (!store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Solo el organizador puede eliminar encuestas' }, 403);
    }
    await store.deleteSubPoll(planRow.id, pollId);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot });
  });

  // ---- Checklist ----
  app.post('/api/plans/:slug/checklist', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = addChecklistSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Ítem inválido' }, 400);
    }

    const authorId = await getAuthorId(c, planRow.id, parsed.data.participantId);
    if (!authorId) return c.json({ error: 'Sesión de participante no válida' }, 403);

    const counts = await store.getPlanResourceCounts(planRow.id);
    if (counts.checklistItems >= quotas.maxChecklistItemsPerPlan) {
      return c.json(
        { error: 'Esta quedada ha alcanzado el límite máximo de tareas en la lista.' },
        400
      );
    }

    const itemId = await store.addChecklistItem(
      planRow.id,
      parsed.data.title,
      parsed.data.assignedTo ?? null,
      authorId
    );
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ itemId, snapshot }, 201);
  });

  app.patch('/api/plans/:slug/checklist/:itemId', async (c) => {
    const slug = c.req.param('slug');
    const itemId = c.req.param('itemId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);
    // Checklist is collaborative for authenticated group members and co-organizers.
    if (!(await getAuthorId(c, planRow.id)) && !store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateChecklistSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Datos inválidos' }, 400);

    try {
      await store.updateChecklistItem(planRow.id, itemId, parsed.data);
      const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
      return c.json({ snapshot });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al actualizar' }, 400);
    }
  });

  app.delete('/api/plans/:slug/checklist/:itemId', async (c) => {
    const slug = c.req.param('slug');
    const itemId = c.req.param('itemId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);
    // Checklist is collaborative for authenticated group members and co-organizers.
    if (!(await getAuthorId(c, planRow.id)) && !store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    await store.deleteChecklistItem(planRow.id, itemId);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot });
  });

  // ---- Carpooling ----
  app.post('/api/plans/:slug/carpools', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = addCarpoolSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Datos de coche inválidos' }, 400);
    }

    if (
      !(await store.verifyParticipantToken(
        planRow.id,
        parsed.data.driverId,
        c.req.header('x-participant-token'),
        planRow.isDemo
      ))
    ) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    const counts = await store.getPlanResourceCounts(planRow.id);
    if (counts.carpools >= quotas.maxCarpoolsPerPlan) {
      return c.json({ error: 'Esta quedada ha alcanzado el límite máximo de coches.' }, 400);
    }

    try {
      const rideId = await store.addCarpoolRide(
        planRow.id,
        parsed.data.driverId,
        parsed.data.origin,
        parsed.data.seatsTotal,
        parsed.data.departureTime ?? '',
        parsed.data.notes ?? ''
      );
      const snapshot = await broadcast(slug, parsed.data.driverId);
      return c.json({ rideId, snapshot }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al añadir coche' }, 400);
    }
  });

  app.patch('/api/plans/:slug/carpools/:rideId', async (c) => {
    const slug = c.req.param('slug');
    const rideId = c.req.param('rideId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const viewerId = await getAuthorId(c, planRow.id);
    const current = await store.getPlanSnapshotBySlug(slug);
    const ride = current?.carpools.find((entry) => entry.id === rideId);
    const isAdmin = store.verifyAdminToken(planRow, c.req.header('x-admin-token'));
    if (!isAdmin && (!viewerId || ride?.driverId !== viewerId)) {
      return c.json({ error: 'Solo el conductor o el organizador puede editar este coche' }, 403);
    }
    if (!ride) return c.json({ error: 'Coche no encontrado' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = updateCarpoolSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Datos de coche inválidos' }, 400);
    }

    try {
      await store.updateCarpoolRide(planRow.id, rideId, parsed.data);
      const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
      return c.json({ snapshot });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Error al actualizar' }, 400);
    }
  });

  app.post('/api/plans/:slug/carpools/:rideId/toggle', async (c) => {
    const slug = c.req.param('slug');
    const rideId = c.req.param('rideId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const body = await c.req.json().catch(() => null);
    const parsed = toggleCarpoolSeatSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Participante inválido' }, 400);

    if (
      !(await store.verifyParticipantToken(
        planRow.id,
        parsed.data.participantId,
        c.req.header('x-participant-token'),
        planRow.isDemo
      ))
    ) {
      return c.json({ error: 'Sesión de participante no válida' }, 403);
    }

    try {
      const result = await store.toggleCarpoolSeat(planRow.id, rideId, parsed.data.participantId);
      const snapshot = await broadcast(slug, parsed.data.participantId);
      return c.json({ ...result, snapshot });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'No se pudo reservar plaza' }, 400);
    }
  });

  app.delete('/api/plans/:slug/carpools/:rideId', async (c) => {
    const slug = c.req.param('slug');
    const rideId = c.req.param('rideId');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    const viewerId = await getAuthorId(c, planRow.id);
    const current = await store.getPlanSnapshotBySlug(slug);
    const ride = current?.carpools.find((entry) => entry.id === rideId);
    const isAdmin = store.verifyAdminToken(planRow, c.req.header('x-admin-token'));
    if (!isAdmin && (!viewerId || ride?.driverId !== viewerId)) {
      return c.json({ error: 'Solo el conductor o el organizador puede borrar este coche' }, 403);
    }
    if (!ride) return c.json({ error: 'Coche no encontrado' }, 404);
    await store.deleteCarpoolRide(planRow.id, rideId);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ snapshot });
  });

  // ---- Plan Settings & Delete (Admin-protected) ----
  app.patch('/api/plans/:slug', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    if (!store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Solo el organizador puede modificar los ajustes de esta quedada' }, 403);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || 'Ajustes inválidos' }, 400);
    }

    const updated = await store.updatePlanSettings(slug, parsed.data);
    if (!updated) return c.json({ error: 'Quedada no encontrada' }, 404);
    const snapshot = await broadcast(slug, await getViewerId(c, planRow.id));
    return c.json({ plan: updated, snapshot });
  });

  app.delete('/api/plans/:slug', async (c) => {
    const slug = c.req.param('slug');
    const planRow = await store.getPlanAuthRowBySlug(slug);
    if (!planRow) return c.json({ error: 'Quedada no encontrada' }, 404);

    if (!store.verifyAdminToken(planRow, c.req.header('x-admin-token'))) {
      return c.json({ error: 'Solo el organizador puede eliminar esta quedada' }, 403);
    }

    await store.deletePlan(slug);
    return c.json({ deleted: true });
  });

  // Production static asset serving + Dynamic Open Graph SPA fallback
  if (staticDir && fs.existsSync(staticDir)) {
    const relRoot = path.relative(process.cwd(), staticDir).replace(/\\/g, '/') || '.';
    app.use('/assets/*', async (c, next) => {
      await next();
      if (c.res.status === 200) {
        c.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    });
    app.use('/assets/*', serveStatic({ root: relRoot }));
    app.use('/favicon.svg', serveStatic({ root: relRoot }));
    app.use('/manifest.webmanifest', serveStatic({ root: relRoot }));
    app.use('/sw.js', async (c, next) => {
      await next();
      c.header('Cache-Control', 'no-cache');
    });
    app.use('/sw.js', serveStatic({ root: relRoot }));

    app.get('*', async (c) => {
      const reqPath = c.req.path;
      if (reqPath.startsWith('/api/')) {
        return c.json({ error: 'Ruta no encontrada' }, 404);
      }
      if (reqPath.startsWith('/assets/')) {
        return c.text('Not found', 404);
      }

      let indexHtml = fs.readFileSync(path.join(staticDir, 'index.html'), 'utf-8');
      const match = reqPath.match(/^\/e\/([^/]+)\/?$/);

      if (match && match[1]) {
        c.header('X-Robots-Tag', 'noindex, nofollow');
        const slug = safeDecodeURIComponent(match[1]);
        if (slug) {
          try {
            const snapshot = await store.getPlanSnapshotBySlug(slug);
            if (snapshot) {
              const lang = resolveRequestLanguage(c.req);
              const isEn = lang === 'en';
              const { plan, participants } = snapshot;
              const ogTitle = `${plan.emoji} ${plan.title} — Shalendar`;
              const confirmedSlotPart = plan.confirmedSlot
                ? ` · ${getSlotMeta(plan.confirmedSlot, lang).label}`
                : '';
              const ogDesc = plan.confirmedDate
                ? isEn
                  ? `Date confirmed: ${formatDateRange(plan.confirmedDate, plan.confirmedEndDate, lang)}${confirmedSlotPart}${plan.confirmedTime ? ` at ${plan.confirmedTime}` : ''}! ${plan.location ? `Location: ${plan.location}.` : ''}`
                  : `¡Fecha confirmada: ${formatDateRange(plan.confirmedDate, plan.confirmedEndDate, lang)}${confirmedSlotPart}${plan.confirmedTime ? ` a las ${plan.confirmedTime}` : ''}! ${plan.location ? `Lugar: ${plan.location}.` : ''}`
                : isEn
                  ? `${participants.length} ${participants.length === 1 ? 'person joined' : 'people joined'}${plan.location ? ` · ${plan.location}` : ''}. Open to mark your available days and vote for your favorite.`
                  : `${participants.length} ${participants.length === 1 ? 'persona apuntada' : 'personas apuntadas'}${plan.location ? ` · ${plan.location}` : ''}. Entra, marca qué días puedes y vota tu favorito.`;
              const origin = resolvePublicOrigin(c.req);
              const ogUrl = `${origin}/e/${encodeURIComponent(slug)}`;
              const ogImage = `${origin}/api/plans/${encodeURIComponent(slug)}/og.png${isEn ? '?lang=en' : ''}`;

              const metaInjection = [
                `<meta property="og:type" content="website" />`,
                `<meta property="og:url" content="${escapeHtmlAttr(ogUrl)}" />`,
                `<meta property="og:title" content="${escapeHtmlAttr(ogTitle)}" />`,
                `<meta property="og:description" content="${escapeHtmlAttr(ogDesc)}" />`,
                `<meta property="og:image" content="${escapeHtmlAttr(ogImage)}" />`,
                `<meta property="og:image:type" content="image/png" />`,
                `<meta property="og:image:width" content="1200" />`,
                `<meta property="og:image:height" content="630" />`,
                `<meta name="twitter:card" content="summary_large_image" />`,
                `<meta name="twitter:title" content="${escapeHtmlAttr(ogTitle)}" />`,
                `<meta name="twitter:description" content="${escapeHtmlAttr(ogDesc)}" />`,
                `<meta name="twitter:image" content="${escapeHtmlAttr(ogImage)}" />`,
              ].join('\n    ');

              indexHtml = indexHtml
                .replace(/<title>.*?<\/title>/, `<title>${escapeHtmlAttr(ogTitle)}</title>`)
                .replace('</head>', `    ${metaInjection}\n  </head>`);
            }
          } catch (err) {
            if (!(err instanceof PlanExpiredError)) {
              throw err;
            }
          }
        }
      }

      c.header('Cache-Control', 'no-cache');
      c.header('Content-Security-Policy', APP_HTML_CSP);
      return c.html(indexHtml);
    });
  }

  return app;
}
