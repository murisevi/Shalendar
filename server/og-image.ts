import fs from 'node:fs';
import { createRequire } from 'node:module';
import { initWasm, Resvg } from '@resvg/resvg-wasm';

const require = createRequire(import.meta.url);

export interface OgCardParams {
  emoji: string;
  title: string;
  location: string;
  subtitle: string;
  badge: string;
  footer: string;
  confirmed?: boolean;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Removes astral-plane emoji / variation selectors that DejaVu Sans cannot rasterize,
 * avoiding tofu boxes in PNG Open Graph cards while keeping full Latin/Spanish glyphs.
 */
function sanitizeForRasterFont(text: string): string {
  return text
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0E\uFE0F\u200D]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Builds the 1200x630 Open Graph SVG card.
 * When `forRaster` is true, uses vector icons and font-safe glyphs so PNG rasterization
 * renders cleanly on minimal containers (e.g. Alpine Linux) with bundled DejaVu Sans.
 */
export function buildOgSvg(params: OgCardParams, options: { forRaster?: boolean } = {}): string {
  const forRaster = Boolean(options.forRaster);
  const esc = escapeXml;
  const fontFamily = forRaster ? 'DejaVu Sans' : 'DejaVu Sans, system-ui, -apple-system, sans-serif';

  const rawTitle = forRaster ? sanitizeForRasterFont(params.title) || 'Shalendar' : params.title;
  const rawLocation = forRaster ? sanitizeForRasterFont(params.location) : params.location;
  const rawSubtitle = forRaster ? sanitizeForRasterFont(params.subtitle) : params.subtitle;
  const rawBadge = forRaster ? sanitizeForRasterFont(params.badge) : params.badge;
  const rawFooter = forRaster ? sanitizeForRasterFont(params.footer) : params.footer;

  const titleText = truncateText(rawTitle, 36);
  const locationText = truncateText(rawLocation, 54);
  const subtitleText = truncateText(rawSubtitle, 58);

  const accentStart = params.confirmed ? '#047857' : '#0f766e';
  const accentMid = params.confirmed ? '#059669' : '#0d9488';
  const accentEnd = params.confirmed ? '#10b981' : '#059669';
  const badgeBg = params.confirmed ? '#d1fae5' : '#ccfbf1';
  const badgeFg = params.confirmed ? '#065f46' : '#0f766e';
  const badgeWidth = Math.min(440, Math.max(210, Math.round(rawBadge.length * 11.2 + 44)));

  const iconContent = forRaster
    ? `
  <rect x="132" y="138" width="56" height="52" rx="12" fill="#ffffff" stroke="#0d9488" stroke-width="4"/>
  <rect x="132" y="138" width="56" height="17" rx="8" fill="#0d9488"/>
  <rect x="132" y="147" width="56" height="8" fill="#0d9488"/>
  <rect x="145" y="129" width="6" height="15" rx="3" fill="#0f766e"/>
  <rect x="169" y="129" width="6" height="15" rx="3" fill="#0f766e"/>
  <path d="M148 171 L157 179 L174 162" fill="none" stroke="#059669" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<text x="160" y="178" font-size="52" text-anchor="middle" font-family="${fontFamily}">${esc(params.emoji)}</text>`;

  const locationBlock = locationText
    ? forRaster
      ? `
  <path d="M126 330 C119 330 114 335 114 342 C114 351 126 361 126 361 C126 361 138 351 138 342 C138 335 133 330 126 330 Z" fill="none" stroke="#0d9488" stroke-width="3"/>
  <circle cx="126" cy="342" r="4" fill="#0d9488"/>
  <text x="148" y="353" font-size="27" font-weight="400" fill="#57534e" font-family="${fontFamily}">${esc(locationText)}</text>`
      : `<text x="112" y="352" font-size="28" font-weight="500" fill="#57534e" font-family="${fontFamily}">📍 ${esc(locationText)}</text>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${accentStart}"/>
      <stop offset="55%" stop-color="${accentMid}"/>
      <stop offset="100%" stop-color="${accentEnd}"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <circle cx="1060" cy="110" r="240" fill="#ffffff" fill-opacity="0.08"/>
  <circle cx="150" cy="540" r="190" fill="#ffffff" fill-opacity="0.06"/>
  <rect x="64" y="64" width="1072" height="502" rx="36" fill="#ffffff" fill-opacity="0.97"/>
  <rect x="112" y="114" width="96" height="96" rx="26" fill="#f0fdfa" stroke="#99f6e4" stroke-width="2"/>
  ${iconContent}
  <rect x="236" y="122" width="${badgeWidth}" height="38" rx="19" fill="${badgeBg}"/>
  <text x="258" y="147" font-size="17" font-weight="700" fill="${badgeFg}" font-family="${fontFamily}">${esc(rawBadge)}</text>
  <text x="112" y="294" font-size="48" font-weight="700" fill="#18181b" font-family="${fontFamily}">${esc(titleText)}</text>
  ${locationBlock}
  <rect x="112" y="400" width="976" height="92" rx="22" fill="#f0fdfa" stroke="#ccfbf1" stroke-width="2"/>
  <text x="144" y="456" font-size="26" font-weight="700" fill="#0f766e" font-family="${fontFamily}">${esc(subtitleText)}</text>
  <text x="1088" y="540" font-size="21" font-weight="700" fill="#78716c" text-anchor="end" font-family="${fontFamily}">${esc(rawFooter)}</text>
</svg>`;
}

interface CacheEntry {
  png: Buffer;
  expiresAt: number;
}

const PNG_CACHE_MAX = 100;
const PNG_CACHE_TTL_MS = 60_000;
const pngCache = new Map<string, CacheEntry>();

let initPromise: Promise<Uint8Array[]> | null = null;

async function ensureResvgInitialized(): Promise<Uint8Array[]> {
  if (!initPromise) {
    initPromise = (async () => {
      const wasmPath = require.resolve('@resvg/resvg-wasm/index_bg.wasm');
      const wasmBytes = fs.readFileSync(wasmPath);
      await initWasm(wasmBytes);

      const regularFontPath = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
      const boldFontPath = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
      return [
        new Uint8Array(fs.readFileSync(regularFontPath)),
        new Uint8Array(fs.readFileSync(boldFontPath)),
      ];
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function renderOgPng(params: OgCardParams): Promise<Buffer> {
  const cacheKey = JSON.stringify(params);
  const now = Date.now();
  const cached = pngCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    // Refresh LRU order
    pngCache.delete(cacheKey);
    pngCache.set(cacheKey, cached);
    return cached.png;
  }

  const fontBuffers = await ensureResvgInitialized();
  const svg = buildOgSvg(params, { forRaster: true });

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      fontBuffers,
      defaultFontFamily: 'DejaVu Sans',
      sansSerifFamily: 'DejaVu Sans',
    },
  });

  try {
    const rendered = resvg.render();
    try {
      const png = Buffer.from(rendered.asPng());
      if (pngCache.size >= PNG_CACHE_MAX) {
        const oldestKey = pngCache.keys().next().value;
        if (oldestKey !== undefined) pngCache.delete(oldestKey);
      }
      pngCache.set(cacheKey, { png, expiresAt: now + PNG_CACHE_TTL_MS });
      return png;
    } finally {
      rendered.free();
    }
  } finally {
    resvg.free();
  }
}
