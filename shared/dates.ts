import type {
  AvailabilityEntry,
  AvailabilitySlot,
  AvailabilityStatus,
  DateRangeSummary,
  DayPartSlot,
  DaySummary,
  HolidayCountry,
  Language,
  MealSlot,
  Participant,
  PlanGranularity,
  PollOption,
  SlotDaySummary,
  SpecificSlot,
  VoteEntry,
  VotingCandidate,
} from './types.js';
import { getHolidayInfo } from './holidays.js';

export const AVATAR_COLORS = [
  '#0D9488', // teal
  '#2563EB', // blue
  '#D97706', // amber
  '#E11D48', // rose
  '#7C3AED', // violet
  '#059669', // emerald
  '#EA580C', // orange
  '#0284C7', // sky
  '#DB2777', // pink
  '#4F46E5', // indigo
];

export const AVATAR_EMOJIS = [
  '😎', '🦊', '🐱', '🐻', '🦁', '🐼', '🐸', '🐙', '🦄', '🌟', '🔥', '🌿',
];

export const PLAN_EMOJIS = [
  '🍕', '🏔️', '🍻', '🏖️', '🎲', '🎬', '☕', '✈️', '🎸', '🍝', '🎉', '🏕️', '🎾', '💻',
];

export interface TimeSlotMeta {
  id: SpecificSlot;
  label: string;
  shortLabel: string;
  emoji: string;
  hint: string;
  defaultTime: string;
}

export const DAY_PART_SLOT_IDS: readonly DayPartSlot[] = ['morning', 'afternoon', 'evening'];
export const MEAL_SLOT_IDS: readonly MealSlot[] = ['breakfast', 'lunch', 'snack', 'dinner'];
export const ALL_SPECIFIC_SLOT_IDS: readonly SpecificSlot[] = [
  ...DAY_PART_SLOT_IDS,
  ...MEAL_SLOT_IDS,
];

export const TIME_SLOTS: Array<{
  id: DayPartSlot;
  label: string;
  shortLabel: string;
  emoji: string;
  hint: string;
  defaultTime: string;
}> = [
  { id: 'morning', label: 'Mañana', shortLabel: 'M', emoji: '☀️', hint: '09:00–14:00', defaultTime: '10:30' },
  { id: 'afternoon', label: 'Tarde', shortLabel: 'T', emoji: '🌤️', hint: '14:00–20:00', defaultTime: '17:00' },
  { id: 'evening', label: 'Noche', shortLabel: 'N', emoji: '🌙', hint: '20:00+', defaultTime: '21:00' },
];

export const TIME_SLOTS_EN: typeof TIME_SLOTS = [
  { id: 'morning', label: 'Morning', shortLabel: 'M', emoji: '☀️', hint: '09:00–14:00', defaultTime: '10:30' },
  { id: 'afternoon', label: 'Afternoon', shortLabel: 'A', emoji: '🌤️', hint: '14:00–20:00', defaultTime: '17:00' },
  { id: 'evening', label: 'Evening', shortLabel: 'E', emoji: '🌙', hint: '20:00+', defaultTime: '21:00' },
];

export const MEAL_SLOTS: Array<{
  id: MealSlot;
  label: string;
  shortLabel: string;
  emoji: string;
  hint: string;
  defaultTime: string;
}> = [
  { id: 'breakfast', label: 'Desayuno', shortLabel: 'D', emoji: '☕', hint: '09:00–11:30', defaultTime: '10:00' },
  { id: 'lunch', label: 'Comida', shortLabel: 'Co', emoji: '🍽️', hint: '13:30–16:00', defaultTime: '14:00' },
  { id: 'snack', label: 'Merienda', shortLabel: 'Me', emoji: '🥐', hint: '17:00–19:30', defaultTime: '17:30' },
  { id: 'dinner', label: 'Cena', shortLabel: 'Ce', emoji: '🍷', hint: '20:30+', defaultTime: '21:00' },
];

export const MEAL_SLOTS_EN: typeof MEAL_SLOTS = [
  { id: 'breakfast', label: 'Breakfast', shortLabel: 'B', emoji: '☕', hint: '09:00–11:30', defaultTime: '10:00' },
  { id: 'lunch', label: 'Lunch', shortLabel: 'L', emoji: '🍽️', hint: '12:30–15:00', defaultTime: '13:30' },
  { id: 'snack', label: 'Snack', shortLabel: 'S', emoji: '🥐', hint: '16:00–18:30', defaultTime: '17:00' },
  { id: 'dinner', label: 'Dinner', shortLabel: 'D', emoji: '🍷', hint: '20:00+', defaultTime: '20:30' },
];

export function isSlotGranularity(granularity: PlanGranularity): boolean {
  return granularity === 'slots' || granularity === 'meals';
}

export function isSpecificSlot(slot: string | null | undefined): slot is SpecificSlot {
  return Boolean(slot && (ALL_SPECIFIC_SLOT_IDS as readonly string[]).includes(slot));
}

export function makeVoteKey(date: string, slot: AvailabilitySlot = 'all'): string {
  return `${date}:${slot || 'all'}`;
}

/**
 * Slot a vote/nomination is stored and matched under: whole-day plans always work per date
 * (`'all'`, exactly like v2), slot/meal plans keep the requested slot (default `'all'`).
 */
export function resolveVoteSlot(
  granularity: PlanGranularity,
  slot: AvailabilitySlot | null | undefined
): AvailabilitySlot {
  return isSlotGranularity(granularity) ? slot || 'all' : 'all';
}

export function getPresetSlotIds(granularity: PlanGranularity): SpecificSlot[] {
  if (granularity === 'meals') return [...MEAL_SLOT_IDS];
  if (granularity === 'slots') return [...DAY_PART_SLOT_IDS];
  return [];
}

export function normalizeEnabledSlots(
  granularity: PlanGranularity,
  rawSlots?: readonly string[] | null
): SpecificSlot[] {
  const allowed = getPresetSlotIds(granularity);
  if (allowed.length === 0) return [];
  if (!rawSlots || rawSlots.length === 0) return allowed;
  const set = new Set(rawSlots);
  const filtered = allowed.filter((slot) => set.has(slot));
  return filtered.length > 0 ? filtered : allowed;
}

export function getTimeSlots(lang: Language = 'es') {
  return lang === 'en' ? TIME_SLOTS_EN : TIME_SLOTS;
}

export function getMealSlots(lang: Language = 'es') {
  return lang === 'en' ? MEAL_SLOTS_EN : MEAL_SLOTS;
}

export function getSlotMeta(slot: SpecificSlot, lang: Language = 'es'): TimeSlotMeta {
  const all: TimeSlotMeta[] = [
    ...(lang === 'en' ? TIME_SLOTS_EN : TIME_SLOTS),
    ...(lang === 'en' ? MEAL_SLOTS_EN : MEAL_SLOTS),
  ];
  return all.find((s) => s.id === slot) ?? all[0];
}

export function getPlanTimeSlots(
  granularity: PlanGranularity,
  enabledSlots?: readonly SpecificSlot[] | null,
  lang: Language = 'es'
): TimeSlotMeta[] {
  const ids = normalizeEnabledSlots(granularity, enabledSlots);
  return ids.map((id) => getSlotMeta(id, lang));
}

export const WEEKDAYS_SHORT_ES = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
export const WEEKDAYS_SHORT_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
export const WEEKDAYS_LONG_ES = [
  'domingo',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
];
export const WEEKDAYS_LONG_EN = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
export const MONTHS_LONG_ES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];
export const MONTHS_LONG_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
export const MONTHS_SHORT_ES = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];
export const MONTHS_SHORT_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function getWeekdaysShort(lang: Language = 'es'): string[] {
  return lang === 'en' ? WEEKDAYS_SHORT_EN : WEEKDAYS_SHORT_ES;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateISO(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatMonthISO(year: number, monthIndex0: number): string {
  return `${year}-${pad2(monthIndex0 + 1)}`;
}

export function parseDateISO(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function addDaysISO(iso: string, delta: number): string {
  const d = parseDateISO(iso);
  d.setDate(d.getDate() + delta);
  return formatDateISO(d);
}

export function parseMonthISO(ym: string): { year: number; month: number } {
  const [y, m] = ym.split('-').map(Number);
  return { year: y, month: (m || 1) - 1 };
}

export function addMonthsISO(ym: string, delta: number): string {
  const { year, month } = parseMonthISO(ym);
  const d = new Date(year, month + delta, 1);
  return formatMonthISO(d.getFullYear(), d.getMonth());
}

export function getMonthLabel(ym: string, lang: Language = 'es'): string {
  const { year, month } = parseMonthISO(ym);
  const months = lang === 'en' ? MONTHS_LONG_EN : MONTHS_LONG_ES;
  const name = months[month] ?? '';
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${year}`;
}

export function getMonthShortLabel(ym: string, lang: Language = 'es'): string {
  const { month } = parseMonthISO(ym);
  const months = lang === 'en' ? MONTHS_SHORT_EN : MONTHS_SHORT_ES;
  const name = months[month] ?? '';
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

export function getMonthLabelEs(ym: string): string {
  return getMonthLabel(ym, 'es');
}

export function formatDateLong(iso: string, lang: Language = 'es'): string {
  const d = parseDateISO(iso);
  if (lang === 'en') {
    const wd = WEEKDAYS_LONG_EN[d.getDay()];
    const month = MONTHS_LONG_EN[d.getMonth()];
    return `${wd}, ${month} ${d.getDate()}`;
  }
  const wd = WEEKDAYS_LONG_ES[d.getDay()];
  const day = d.getDate();
  const month = MONTHS_LONG_ES[d.getMonth()];
  return `${wd.charAt(0).toUpperCase()}${wd.slice(1)}, ${day} de ${month}`;
}

export function formatDateLongEs(iso: string): string {
  return formatDateLong(iso, 'es');
}

export function formatDateRange(
  startIso: string,
  endIso: string | null | undefined,
  lang: Language = 'es'
): string {
  if (!endIso || endIso <= startIso) return formatDateLong(startIso, lang);
  const s = parseDateISO(startIso);
  const e = parseDateISO(endIso);
  if (lang === 'en') {
    const sWd = WEEKDAYS_LONG_EN[s.getDay()].slice(0, 3);
    const eWd = WEEKDAYS_LONG_EN[e.getDay()].slice(0, 3);
    if (s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) {
      return `${sWd} ${s.getDate()} – ${eWd} ${e.getDate()} ${MONTHS_SHORT_EN[s.getMonth()]}`;
    }
    return `${sWd} ${MONTHS_SHORT_EN[s.getMonth()]} ${s.getDate()} – ${eWd} ${MONTHS_SHORT_EN[e.getMonth()]} ${e.getDate()}`;
  }
  const sWd = WEEKDAYS_LONG_ES[s.getDay()].slice(0, 3);
  const eWd = WEEKDAYS_LONG_ES[e.getDay()].slice(0, 3);
  const cap = (str: string) => str.charAt(0).toUpperCase() + str.slice(1);
  if (s.getMonth() === e.getMonth() && s.getFullYear() === e.getFullYear()) {
    return `${cap(sWd)} ${s.getDate()} – ${cap(eWd)} ${e.getDate()} de ${MONTHS_LONG_ES[s.getMonth()]}`;
  }
  return `${cap(sWd)} ${s.getDate()} ${MONTHS_SHORT_ES[s.getMonth()]} – ${cap(eWd)} ${e.getDate()} ${MONTHS_SHORT_ES[e.getMonth()]}`;
}

export function formatDateRangeEs(startIso: string, endIso: string | null | undefined): string {
  return formatDateRange(startIso, endIso, 'es');
}

export function formatDateShortParts(
  iso: string,
  lang: Language = 'es'
): {
  weekday: string;
  day: number;
  month: string;
  year: number;
} {
  const d = parseDateISO(iso);
  const weekdays = lang === 'en' ? WEEKDAYS_LONG_EN : WEEKDAYS_LONG_ES;
  const monthsShort = lang === 'en' ? MONTHS_SHORT_EN : MONTHS_SHORT_ES;
  const wd = weekdays[d.getDay()].slice(0, 3).toUpperCase();
  return {
    weekday: wd,
    day: d.getDate(),
    month: monthsShort[d.getMonth()].toUpperCase(),
    year: d.getFullYear(),
  };
}

export function formatDateShortPartsEs(iso: string): {
  weekday: string;
  day: number;
  month: string;
  year: number;
} {
  return formatDateShortParts(iso, 'es');
}

export interface CalendarCell {
  date: string; // YYYY-MM-DD
  dayNumber: number;
  weekdayIndexMon: number; // 0 = Mon .. 6 = Sun
  inCurrentMonth: boolean;
  isWeekend: boolean;
  isToday: boolean;
  isPast: boolean;
}

/**
 * Generates a Monday-first 6-row (or 5-row) calendar grid for the given YYYY-MM.
 */
export function buildMonthGrid(ym: string, todayISO = formatDateISO(new Date())): CalendarCell[] {
  const { year, month } = parseMonthISO(ym);
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);

  const startOffset = (firstDay.getDay() + 6) % 7;
  const totalDays = lastDay.getDate();
  const totalCells = Math.ceil((startOffset + totalDays) / 7) * 7;

  const cells: CalendarCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const d = new Date(year, month, 1 - startOffset + i);
    const iso = formatDateISO(d);
    const dow = d.getDay();
    cells.push({
      date: iso,
      dayNumber: d.getDate(),
      weekdayIndexMon: (dow + 6) % 7,
      inCurrentMonth: d.getMonth() === month,
      isWeekend: dow === 0 || dow === 6,
      isToday: iso === todayISO,
      isPast: iso < todayISO,
    });
  }
  return cells;
}

export function isSaturdayOrSunday(iso: string): boolean {
  const dow = parseDateISO(iso).getDay();
  return dow === 0 || dow === 6;
}

export function isFriSatSun(iso: string): boolean {
  const dow = parseDateISO(iso).getDay();
  return dow === 5 || dow === 6 || dow === 0;
}

export function isVotingEffectivelyOpen(plan: {
  votingOpen: boolean;
  votingDeadline?: string | null;
}): boolean {
  if (!plan.votingOpen) return false;
  if (plan.votingDeadline) {
    const deadlineMs = Date.parse(plan.votingDeadline);
    if (!Number.isNaN(deadlineMs) && Date.now() >= deadlineMs) {
      return false;
    }
  }
  return true;
}

/**
 * Resolves a participant's status for whole-day mode.
 */
function resolveWholeDayStatus(
  entries: AvailabilityEntry[] | undefined
): AvailabilityStatus | null {
  if (!entries || entries.length === 0) return null;
  const allEntry = entries.find((e) => e.slot === 'all') ?? entries[0];
  return allEntry?.status ?? null;
}

/**
 * Computes rich per-day availability, slot summaries, notes, required-attendee checks, and votes.
 * In slot modes ('slots' or 'meals'), day-level overlap uses the best matching enabled slot
 * (or `slotFilter` when specified) so two friends available in disjoint slots never create a false 2/2 match.
 */
export function computeDaySummaries(params: {
  participants: Participant[];
  availabilities: AvailabilityEntry[];
  votes: VoteEntry[];
  pollOptions: PollOption[];
  filterParticipantIds?: string[];
  requiredParticipantIds?: string[];
  granularity?: PlanGranularity;
  enabledSlots?: readonly SpecificSlot[] | null;
  slotFilter?: SpecificSlot | null;
  extraDates?: string[];
}): Map<string, DaySummary> {
  const {
    participants,
    availabilities,
    votes,
    pollOptions,
    filterParticipantIds = [],
    requiredParticipantIds = [],
    granularity = 'day',
    enabledSlots = null,
    slotFilter = null,
    extraDates = [],
  } = params;

  const filterSet = new Set(filterParticipantIds);
  const activeParticipants =
    filterSet.size > 0
      ? participants.filter((p) => filterSet.has(p.id))
      : participants;
  const activeIds = new Set(activeParticipants.map((p) => p.id));
  const participantById = new Map(participants.map((p) => [p.id, p]));
  const pollOptionsByDate = new Map<string, PollOption[]>();
  const pollOptionByDateSlot = new Map<string, PollOption>();
  for (const o of pollOptions) {
    const slot: AvailabilitySlot = o.slot || 'all';
    const normalized: PollOption = { ...o, slot };
    const list = pollOptionsByDate.get(o.date) ?? [];
    list.push(normalized);
    pollOptionsByDate.set(o.date, list);
    pollOptionByDateSlot.set(`${o.date}:${slot}`, normalized);
  }

  const validRequiredIds = requiredParticipantIds.filter((id) => participantById.has(id));
  const useSlots = isSlotGranularity(granularity);
  const planSlotIds = useSlots ? normalizeEnabledSlots(granularity, enabledSlots) : [];
  const activeSlotFilter =
    useSlots && slotFilter && planSlotIds.includes(slotFilter) ? slotFilter : null;

  const allDates = new Set<string>(extraDates);
  for (const a of availabilities) allDates.add(a.date);
  for (const v of votes) allDates.add(v.date);
  for (const o of pollOptions) allDates.add(o.date);

  const availByDate = new Map<string, Map<string, AvailabilityEntry[]>>();
  for (const a of availabilities) {
    let byPart = availByDate.get(a.date);
    if (!byPart) {
      byPart = new Map();
      availByDate.set(a.date, byPart);
    }
    const list = byPart.get(a.participantId) ?? [];
    list.push({ ...a, slot: a.slot || 'all' });
    byPart.set(a.participantId, list);
  }

  const votesByDate = new Map<string, Participant[]>();
  const votesByDateSlot = new Map<string, Participant[]>();
  for (const v of votes) {
    const p = participantById.get(v.participantId);
    if (!p) continue;
    const slot: AvailabilitySlot = v.slot || 'all';
    const arr = votesByDate.get(v.date) ?? [];
    arr.push(p);
    votesByDate.set(v.date, arr);

    const slotKey = `${v.date}:${slot}`;
    const slotArr = votesByDateSlot.get(slotKey) ?? [];
    slotArr.push(p);
    votesByDateSlot.set(slotKey, slotArr);
  }

  const result = new Map<string, DaySummary>();
  const denom = Math.max(activeParticipants.length, 1);

  for (const date of allDates) {
    const byPart = availByDate.get(date);
    const notesByParticipant: Record<string, string> = {};

    // Collect notes across all participants on this day
    if (byPart) {
      for (const [pid, entries] of byPart.entries()) {
        const note = entries.map((e) => e.note?.trim()).find(Boolean);
        if (note) notesByParticipant[pid] = note;
      }
    }

    if (useSlots) {
      const slotMap: Partial<Record<SpecificSlot, SlotDaySummary>> = {};
      let bestSlot: SpecificSlot | null = null;
      let bestSummary: SlotDaySummary | null = null;

      for (const slotKey of planSlotIds) {
        const sYes: Participant[] = [];
        const sMaybe: Participant[] = [];
        const sNo: Participant[] = [];
        const sPending: Participant[] = [];

        for (const p of activeParticipants) {
          const entries = byPart?.get(p.id) ?? [];
          const match = entries.find((e) => e.slot === slotKey) ?? entries.find((e) => e.slot === 'all');
          if (match?.status === 'yes') sYes.push(p);
          else if (match?.status === 'maybe') sMaybe.push(p);
          else if (match?.status === 'no') sNo.push(p);
          else sPending.push(p);
        }

        let sAllRequiredAvailable = true;
        if (validRequiredIds.length > 0) {
          for (const reqId of validRequiredIds) {
            const entries = byPart?.get(reqId) ?? [];
            const match = entries.find((e) => e.slot === slotKey) ?? entries.find((e) => e.slot === 'all');
            if (match?.status !== 'yes') {
              sAllRequiredAvailable = false;
              break;
            }
          }
        }

        const sScore = sYes.length + sMaybe.length * 0.45;
        const sRatio = activeParticipants.length > 0 ? Math.min(1, sScore / denom) : 0;
        const slotSummary: SlotDaySummary = {
          slot: slotKey,
          yes: sYes,
          maybe: sMaybe,
          no: sNo,
          pending: sPending,
          votes: votesByDateSlot.get(`${date}:${slotKey}`) ?? [],
          pollOption: pollOptionByDateSlot.get(`${date}:${slotKey}`) ?? null,
          score: sScore,
          ratio: sRatio,
          allRequiredAvailable: sAllRequiredAvailable,
        };
        slotMap[slotKey] = slotSummary;

        if (sScore > 0) {
          const isBetter =
            !bestSummary ||
            (validRequiredIds.length > 0 &&
              slotSummary.allRequiredAvailable !== bestSummary.allRequiredAvailable &&
              slotSummary.allRequiredAvailable) ||
            ((validRequiredIds.length === 0 ||
              slotSummary.allRequiredAvailable === bestSummary.allRequiredAvailable) &&
              (slotSummary.score > bestSummary.score + 0.001 ||
                (Math.abs(slotSummary.score - bestSummary.score) <= 0.001 &&
                  (slotSummary.yes.length > bestSummary.yes.length ||
                    (slotSummary.yes.length === bestSummary.yes.length &&
                      slotSummary.no.length < bestSummary.no.length)))));
          if (isBetter) {
            bestSlot = slotKey;
            bestSummary = slotSummary;
          }
        }
      }

      const chosen = activeSlotFilter ? slotMap[activeSlotFilter] ?? null : bestSummary;
      let yes: Participant[];
      let maybe: Participant[];
      let no: Participant[];
      let pending: Participant[];
      let score: number;
      let ratio: number;
      let allRequiredAvailable: boolean;

      if (chosen) {
        yes = chosen.yes;
        maybe = chosen.maybe;
        no = chosen.no;
        pending = chosen.pending;
        score = chosen.score;
        ratio = chosen.ratio;
        allRequiredAvailable = chosen.allRequiredAvailable;
      } else {
        yes = [];
        maybe = [];
        no = [];
        pending = [];
        for (const p of activeParticipants) {
          const entries = byPart?.get(p.id) ?? [];
          const hasNo = planSlotIds.some((slotKey) => {
            const match = entries.find((e) => e.slot === slotKey) ?? entries.find((e) => e.slot === 'all');
            return match?.status === 'no';
          });
          if (hasNo) no.push(p);
          else pending.push(p);
        }
        score = 0;
        ratio = 0;
        allRequiredAvailable = validRequiredIds.length === 0;
      }

      const allFilteredAvailable =
        activeIds.size > 0 && yes.length === activeParticipants.length;

      const datePollOptions = pollOptionsByDate.get(date) ?? [];
      const primaryPollOption =
        (activeSlotFilter ? pollOptionByDateSlot.get(`${date}:${activeSlotFilter}`) : undefined) ??
        (bestSlot ? pollOptionByDateSlot.get(`${date}:${bestSlot}`) : undefined) ??
        pollOptionByDateSlot.get(`${date}:all`) ??
        datePollOptions[0] ??
        null;

      result.set(date, {
        date,
        yes,
        maybe,
        no,
        pending,
        votes: votesByDate.get(date) ?? [],
        pollOption: primaryPollOption,
        pollOptions: datePollOptions,
        score,
        ratio,
        allFilteredAvailable,
        allRequiredAvailable,
        notesByParticipant,
        hasNotes: Object.keys(notesByParticipant).length > 0,
        slots: slotMap,
        bestSlot: activeSlotFilter ?? bestSlot,
      });
      continue;
    }

    // Whole-day mode ('day')
    const yes: Participant[] = [];
    const maybe: Participant[] = [];
    const no: Participant[] = [];
    const pending: Participant[] = [];

    for (const p of activeParticipants) {
      const effective = resolveWholeDayStatus(byPart?.get(p.id));
      if (!effective) {
        pending.push(p);
      } else if (effective === 'yes') {
        yes.push(p);
      } else if (effective === 'maybe') {
        maybe.push(p);
      } else {
        no.push(p);
      }
    }

    // Check required attendees against full participant pool (not just filtered)
    let allRequiredAvailable = true;
    if (validRequiredIds.length > 0) {
      for (const reqId of validRequiredIds) {
        const st = resolveWholeDayStatus(byPart?.get(reqId));
        if (st !== 'yes') {
          allRequiredAvailable = false;
          break;
        }
      }
    }

    const score = yes.length + maybe.length * 0.45;
    const ratio = activeParticipants.length > 0 ? Math.min(1, score / denom) : 0;
    const allFilteredAvailable =
      activeIds.size > 0 && yes.length === activeParticipants.length;

    const datePollOptions = pollOptionsByDate.get(date) ?? [];
    result.set(date, {
      date,
      yes,
      maybe,
      no,
      pending,
      votes: votesByDate.get(date) ?? [],
      pollOption: pollOptionByDateSlot.get(`${date}:all`) ?? datePollOptions[0] ?? null,
      pollOptions: datePollOptions,
      score,
      ratio,
      allFilteredAvailable,
      allRequiredAvailable,
      notesByParticipant,
      hasNotes: Object.keys(notesByParticipant).length > 0,
    });
  }

  return result;
}

export type RankingSortMode = 'smart' | 'votes' | 'availability';

/**
 * Ranks the best candidate days for voting and top suggestions.
 * - 'smart': balances availability + votes + required attendees so 1 lone vote never beats a 5/5 consensus day.
 * - 'votes': strictly sorts by vote count first.
 * - 'availability': strictly sorts by attendance score first.
 */
export function rankBestDates(
  summaries: Map<string, DaySummary>,
  limit = 10,
  mode: RankingSortMode = 'votes',
  hasRequiredAttendees = false,
  today = formatDateISO(new Date())
): DaySummary[] {
  const list = Array.from(summaries.values()).filter(
    (s) => s.date >= today && (s.yes.length > 0 || s.maybe.length > 0 || s.votes.length > 0 || s.pollOption !== null)
  );

  list.sort((a, b) => {
    if (mode === 'smart') {
      if (hasRequiredAttendees && a.allRequiredAvailable !== b.allRequiredAvailable) {
        return a.allRequiredAvailable ? -1 : 1;
      }
      const smartA = a.score * 1.15 + a.votes.length * 0.85 - a.no.length * 0.25;
      const smartB = b.score * 1.15 + b.votes.length * 0.85 - b.no.length * 0.25;
      if (Math.abs(smartB - smartA) > 0.001) return smartB - smartA;
      if (b.votes.length !== a.votes.length) return b.votes.length - a.votes.length;
      if (b.yes.length !== a.yes.length) return b.yes.length - a.yes.length;
      return a.date.localeCompare(b.date);
    }

    if (mode === 'availability') {
      if (hasRequiredAttendees && a.allRequiredAvailable !== b.allRequiredAvailable) {
        return a.allRequiredAvailable ? -1 : 1;
      }
      if (b.yes.length !== a.yes.length) return b.yes.length - a.yes.length;
      if (b.score !== a.score) return b.score - a.score;
      if (a.no.length !== b.no.length) return a.no.length - b.no.length;
      if (b.votes.length !== a.votes.length) return b.votes.length - a.votes.length;
      return a.date.localeCompare(b.date);
    }

    // Default 'votes' (preserves existing behavior)
    if (b.votes.length !== a.votes.length) return b.votes.length - a.votes.length;
    if (b.yes.length !== a.yes.length) return b.yes.length - a.yes.length;
    if (b.score !== a.score) return b.score - a.score;
    if (a.no.length !== b.no.length) return a.no.length - b.no.length;
    return a.date.localeCompare(b.date);
  });

  return list.slice(0, limit);
}

/**
 * Ranks voting candidates by `(date, slot)` for slot/meal plans, or by `(date, 'all')` for whole-day plans.
 * Preserves legacy `'all'` votes/nominations on slot plans so historical data never disappears.
 */
export function rankVotingCandidates(params: {
  summaries: Map<string, DaySummary>;
  participants: Participant[];
  votes: VoteEntry[];
  pollOptions: PollOption[];
  granularity: PlanGranularity;
  enabledSlots?: readonly SpecificSlot[] | null;
  filterParticipantIds?: string[];
  requiredParticipantIds?: string[];
  limit?: number;
  mode?: RankingSortMode;
  today?: string;
}): VotingCandidate[] {
  const {
    summaries,
    participants,
    votes,
    pollOptions,
    granularity,
    enabledSlots = null,
    filterParticipantIds = [],
    requiredParticipantIds = [],
    limit = 12,
    mode = 'smart',
    today = formatDateISO(new Date()),
  } = params;

  const participantById = new Map(participants.map((p) => [p.id, p]));
  const validRequiredIds = requiredParticipantIds.filter((id) => participantById.has(id));
  const hasRequired = validRequiredIds.length > 0;

  if (!isSlotGranularity(granularity)) {
    return rankBestDates(summaries, limit, mode, hasRequired, today).map((s) => ({
      key: makeVoteKey(s.date, 'all'),
      date: s.date,
      slot: 'all',
      yes: s.yes,
      maybe: s.maybe,
      no: s.no,
      pending: s.pending,
      votes: s.votes,
      pollOption: s.pollOption,
      score: s.score,
      ratio: s.ratio,
      allFilteredAvailable: s.allFilteredAvailable,
      allRequiredAvailable: s.allRequiredAvailable,
    }));
  }

  const filterSet = new Set(filterParticipantIds);
  const activeParticipants =
    filterSet.size > 0
      ? participants.filter((p) => filterSet.has(p.id))
      : participants;
  const activeCount = activeParticipants.length;

  const planSlotIds = normalizeEnabledSlots(granularity, enabledSlots);
  const slotOrder = new Map<string, number>();
  planSlotIds.forEach((slotId, i) => slotOrder.set(slotId, i));
  ALL_SPECIFIC_SLOT_IDS.forEach((slotId) => {
    if (!slotOrder.has(slotId)) slotOrder.set(slotId, slotOrder.size);
  });
  slotOrder.set('all', slotOrder.size);

  const votesByKey = new Map<string, Participant[]>();
  const extraSlotsByDate = new Map<string, Set<AvailabilitySlot>>();
  for (const v of votes) {
    const p = participantById.get(v.participantId);
    if (!p) continue;
    const slot: AvailabilitySlot = v.slot || 'all';
    const key = makeVoteKey(v.date, slot);
    const list = votesByKey.get(key) ?? [];
    list.push(p);
    votesByKey.set(key, list);

    if (!planSlotIds.includes(slot as SpecificSlot)) {
      const set = extraSlotsByDate.get(v.date) ?? new Set();
      set.add(slot);
      extraSlotsByDate.set(v.date, set);
    }
  }

  const pollOptionByKey = new Map<string, PollOption>();
  for (const o of pollOptions) {
    const slot: AvailabilitySlot = o.slot || 'all';
    const key = makeVoteKey(o.date, slot);
    pollOptionByKey.set(key, { ...o, slot });

    if (!planSlotIds.includes(slot as SpecificSlot)) {
      const set = extraSlotsByDate.get(o.date) ?? new Set();
      set.add(slot);
      extraSlotsByDate.set(o.date, set);
    }
  }

  const allDates = new Set<string>();
  for (const d of summaries.keys()) allDates.add(d);
  for (const v of votes) allDates.add(v.date);
  for (const o of pollOptions) allDates.add(o.date);

  const candidates: VotingCandidate[] = [];

  for (const date of allDates) {
    if (date < today) continue;
    const daySum = summaries.get(date);
    const slotsToCheck: AvailabilitySlot[] = [...planSlotIds];
    const extras = extraSlotsByDate.get(date);
    if (extras) {
      for (const s of extras) {
        if (!slotsToCheck.includes(s)) slotsToCheck.push(s);
      }
    }

    for (const slot of slotsToCheck) {
      const key = makeVoteKey(date, slot);
      const slotVotes = votesByKey.get(key) ?? [];
      const slotPollOption = pollOptionByKey.get(key) ?? null;

      let yes: Participant[];
      let maybe: Participant[];
      let no: Participant[];
      let pending: Participant[];
      let score: number;
      let ratio: number;
      let allRequiredAvailable: boolean;
      let allFilteredAvailable: boolean;

      if (slot !== 'all' && daySum?.slots?.[slot]) {
        const sSum = daySum.slots[slot]!;
        yes = sSum.yes;
        maybe = sSum.maybe;
        no = sSum.no;
        pending = sSum.pending;
        score = sSum.score;
        ratio = sSum.ratio;
        allRequiredAvailable = sSum.allRequiredAvailable;
        allFilteredAvailable = activeCount > 0 && yes.length === activeCount;
      } else if (slot === 'all' && daySum) {
        yes = daySum.yes;
        maybe = daySum.maybe;
        no = daySum.no;
        pending = daySum.pending;
        score = daySum.score;
        ratio = daySum.ratio;
        allRequiredAvailable = daySum.allRequiredAvailable;
        allFilteredAvailable = daySum.allFilteredAvailable;
      } else {
        yes = [];
        maybe = [];
        no = [];
        pending = activeParticipants;
        score = 0;
        ratio = 0;
        allRequiredAvailable = !hasRequired;
        allFilteredAvailable = false;
      }

      if (yes.length === 0 && maybe.length === 0 && slotVotes.length === 0 && slotPollOption === null) {
        continue;
      }

      candidates.push({
        key,
        date,
        slot,
        yes,
        maybe,
        no,
        pending,
        votes: slotVotes,
        pollOption: slotPollOption,
        score,
        ratio,
        allFilteredAvailable,
        allRequiredAvailable,
      });
    }
  }

  candidates.sort((a, b) => {
    if (mode === 'smart') {
      if (hasRequired && a.allRequiredAvailable !== b.allRequiredAvailable) {
        return a.allRequiredAvailable ? -1 : 1;
      }
      const smartA = a.score * 1.15 + a.votes.length * 0.85 - a.no.length * 0.25;
      const smartB = b.score * 1.15 + b.votes.length * 0.85 - b.no.length * 0.25;
      if (Math.abs(smartB - smartA) > 0.001) return smartB - smartA;
      if (b.votes.length !== a.votes.length) return b.votes.length - a.votes.length;
      if (b.yes.length !== a.yes.length) return b.yes.length - a.yes.length;
    } else if (mode === 'availability') {
      if (hasRequired && a.allRequiredAvailable !== b.allRequiredAvailable) {
        return a.allRequiredAvailable ? -1 : 1;
      }
      if (b.yes.length !== a.yes.length) return b.yes.length - a.yes.length;
      if (b.score !== a.score) return b.score - a.score;
      if (a.no.length !== b.no.length) return a.no.length - b.no.length;
      if (b.votes.length !== a.votes.length) return b.votes.length - a.votes.length;
    } else {
      if (b.votes.length !== a.votes.length) return b.votes.length - a.votes.length;
      if (b.yes.length !== a.yes.length) return b.yes.length - a.yes.length;
      if (b.score !== a.score) return b.score - a.score;
      if (a.no.length !== b.no.length) return a.no.length - b.no.length;
    }

    const dateCmp = a.date.localeCompare(b.date);
    if (dateCmp !== 0) return dateCmp;
    return (slotOrder.get(a.slot) ?? 99) - (slotOrder.get(b.slot) ?? 99);
  });

  return candidates.slice(0, limit);
}

/**
 * Finds the best consecutive multi-day blocks (e.g., 2–7 day getaways/trips).
 */
export function rankBestRanges(params: {
  summaries: Map<string, DaySummary>;
  participants: Participant[];
  durationDays: number;
  requiredParticipantIds?: string[];
  holidayCountry?: HolidayCountry;
  limit?: number;
  today?: string;
}): DateRangeSummary[] {
  const {
    summaries,
    participants,
    durationDays,
    requiredParticipantIds = [],
    holidayCountry = 'ES',
    limit = 6,
    today = formatDateISO(new Date()),
  } = params;

  if (durationDays < 2 || participants.length === 0) return [];

  const candidateStartDates = new Set<string>();
  for (const s of summaries.values()) {
    if (s.yes.length > 0 || s.maybe.length > 0) {
      candidateStartDates.add(s.date);
      // Also consider blocks ending/spanning this active date
      for (let back = 1; back < durationDays; back++) {
        candidateStartDates.add(addDaysISO(s.date, -back));
      }
    }
  }

  const validRequired = new Set(
    requiredParticipantIds.filter((id) => participants.some((p) => p.id === id))
  );
  const results: DateRangeSummary[] = [];
  const denom = Math.max(participants.length, 1);

  for (const startDate of candidateStartDates) {
    if (startDate < today) continue;
    const dates: string[] = [];
    for (let i = 0; i < durationDays; i++) {
      dates.push(addDaysISO(startDate, i));
    }

    const fullYes: Participant[] = [];
    const fullYesOrMaybe: Participant[] = [];

    for (const p of participants) {
      let allYes = true;
      let allYesOrMaybe = true;
      for (const d of dates) {
        const s = summaries.get(d);
        const isYes = s?.yes.some((x) => x.id === p.id) ?? false;
        const isMaybe = s?.maybe.some((x) => x.id === p.id) ?? false;
        if (!isYes) allYes = false;
        if (!isYes && !isMaybe) {
          allYesOrMaybe = false;
          break;
        }
      }
      if (allYes) fullYes.push(p);
      if (allYesOrMaybe) fullYesOrMaybe.push(p);
    }

    if (fullYes.length === 0 && fullYesOrMaybe.length === 0) continue;

    const onlyMaybeCount = fullYesOrMaybe.length - fullYes.length;
    const allRequiredAvailable =
      validRequired.size === 0 ||
      Array.from(validRequired).every((id) => fullYes.some((p) => p.id === id));

    const includesWeekend = dates.some((d) => isSaturdayOrSunday(d));
    const includesHoliday = dates.some((d) => getHolidayInfo(d, holidayCountry) !== null);
    const score =
      fullYes.length +
      onlyMaybeCount * 0.45 +
      (includesWeekend ? 0.15 : 0) +
      (includesHoliday ? 0.2 : 0);
    const ratio = Math.min(1, (fullYes.length + onlyMaybeCount * 0.45) / denom);

    results.push({
      startDate,
      endDate: dates[dates.length - 1],
      dates,
      durationDays,
      fullYes,
      fullYesOrMaybe,
      allRequiredAvailable,
      includesWeekend,
      includesHoliday,
      score,
      ratio,
    });
  }

  results.sort((a, b) => {
    if (validRequired.size > 0 && a.allRequiredAvailable !== b.allRequiredAvailable) {
      return a.allRequiredAvailable ? -1 : 1;
    }
    if (b.fullYes.length !== a.fullYes.length) return b.fullYes.length - a.fullYes.length;
    if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
    return a.startDate.localeCompare(b.startDate);
  });

  return results.slice(0, limit);
}

/**
 * Helper to compute end date + time accurately even when crossing midnight.
 */
function computeEndDateTime(
  startDateIso: string,
  startTime: string,
  durationMinutes: number
): { endDateCompact: string; endTimeCompact: string } {
  const [hh, mm] = startTime.split(':').map(Number);
  const start = parseDateISO(startDateIso);
  start.setHours(hh || 0, mm || 0, 0, 0);
  const end = new Date(start.getTime() + Math.max(15, durationMinutes) * 60_000);
  return {
    endDateCompact: formatDateISO(end).replace(/-/g, ''),
    endTimeCompact: `${pad2(end.getHours())}${pad2(end.getMinutes())}00`,
  };
}

/**
 * Builds an .ics calendar file string for a confirmed quedada date (handles midnight rollover & multi-day!).
 */
export function buildIcsContent(params: {
  title: string;
  description?: string;
  location?: string;
  date: string; // YYYY-MM-DD
  endDate?: string | null; // YYYY-MM-DD (inclusive for multi-day)
  time?: string | null; // HH:MM
  durationMinutes?: number;
  timezone?: string | null;
  url?: string;
  lang?: Language;
}): string {
  const cleanDate = params.date.replace(/-/g, '');
  const uid = `shalendar-${cleanDate}-${Math.random().toString(36).slice(2, 10)}@shalendar.app`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const escapeIcs = (s: string) =>
    s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

  const isMultiDay = Boolean(params.endDate && params.endDate > params.date);
  let dtLines: string[];

  if (isMultiDay) {
    // All-day multi-day event (DTEND is exclusive in iCalendar RFC 5545)
    const exclusiveEnd = addDaysISO(params.endDate!, 1).replace(/-/g, '');
    dtLines = [
      `DTSTART;VALUE=DATE:${cleanDate}`,
      `DTEND;VALUE=DATE:${exclusiveEnd}`,
    ];
  } else if (params.time && /^\d{2}:\d{2}$/.test(params.time)) {
    const [hh, mm] = params.time.split(':').map(Number);
    const startCompact = `${cleanDate}T${pad2(hh)}${pad2(mm)}00`;
    const { endDateCompact, endTimeCompact } = computeEndDateTime(
      params.date,
      params.time,
      params.durationMinutes ?? 180
    );
    const tzPart = params.timezone ? `;TZID=${params.timezone}` : '';
    dtLines = [
      `DTSTART${tzPart}:${startCompact}`,
      `DTEND${tzPart}:${endDateCompact}T${endTimeCompact}`,
    ];
  } else {
    const cleanNext = addDaysISO(params.date, 1).replace(/-/g, '');
    dtLines = [
      `DTSTART;VALUE=DATE:${cleanDate}`,
      `DTEND;VALUE=DATE:${cleanNext}`,
    ];
  }

  const viewPrefix = params.lang === 'en' ? 'View plan' : 'Ver quedada';
  const prodId = params.lang === 'en' ? '-//Shalendar//Plans//EN' : '-//Shalendar//Quedadas//ES';
  const descParts = [params.description, params.url ? `${viewPrefix}: ${params.url}` : ''].filter(Boolean);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    ...dtLines,
    `SUMMARY:${escapeIcs(params.title)}`,
    ...(params.location ? [`LOCATION:${escapeIcs(params.location)}`] : []),
    ...(descParts.length ? [`DESCRIPTION:${escapeIcs(descParts.join('\n'))}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  return lines.join('\r\n');
}

export function buildGoogleCalendarUrl(params: {
  title: string;
  description?: string;
  location?: string;
  date: string;
  endDate?: string | null;
  time?: string | null;
  durationMinutes?: number;
  timezone?: string | null;
}): string {
  const cleanDate = params.date.replace(/-/g, '');
  const isMultiDay = Boolean(params.endDate && params.endDate > params.date);
  let datesParam: string;

  if (isMultiDay) {
    const exclusiveEnd = addDaysISO(params.endDate!, 1).replace(/-/g, '');
    datesParam = `${cleanDate}/${exclusiveEnd}`;
  } else if (params.time && /^\d{2}:\d{2}$/.test(params.time)) {
    const [hh, mm] = params.time.split(':').map(Number);
    const { endDateCompact, endTimeCompact } = computeEndDateTime(
      params.date,
      params.time,
      params.durationMinutes ?? 180
    );
    datesParam = `${cleanDate}T${pad2(hh)}${pad2(mm)}00/${endDateCompact}T${endTimeCompact}`;
  } else {
    datesParam = `${cleanDate}/${addDaysISO(params.date, 1).replace(/-/g, '')}`;
  }

  const url = new URL('https://calendar.google.com/calendar/render');
  url.searchParams.set('action', 'TEMPLATE');
  url.searchParams.set('text', params.title);
  url.searchParams.set('dates', datesParam);
  if (params.timezone) url.searchParams.set('ctz', params.timezone);
  if (params.location) url.searchParams.set('location', params.location);
  if (params.description) url.searchParams.set('details', params.description);
  return url.toString();
}
