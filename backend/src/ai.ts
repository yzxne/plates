// Anthropic proxy for AI meal scans and text estimates (brief §6 / §6A).
// The phone never sees the API key. Every call checks the monthly cap first and is logged to AIUsage.
import Anthropic from '@anthropic-ai/sdk';
import {
  AI_MODEL, AI_RESULT_SCHEMA, contextText, costUsd, SYSTEM_PROMPT, validateAiResult, type AiItem, type EstimateContext,
} from '../../shared/ai';
import { chicagoDate } from '../../shared/schema';
import type { Env } from './env';
import { HttpError } from './http';
import type { Sheets } from './sheets';
import { getUser, OWNER, rawKv, tzOf, uidOf } from './users';

const MAX_IMAGE_B64 = 3_000_000; // ~2.2 MB per image after base64; the phone sends ~200–400 KB
const MEDIA = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface ImageIn { data: string; media_type: string }

// Testers' AI calls are billed to the owner's key. Their Sheet's AIUsage tab is theirs to edit, so the limit that
// counts is kept server-side: spend per month in their KV, and the cap in their user record (users.ts).
export const DEFAULT_TESTER_CAP_USD = 1;
const spendKey = (month: string) => `ai:spend:${month}`;

async function serverLimit(env: Env, month: string): Promise<{ spent: number; cap: number } | null> {
  const uid = uidOf(env);
  if (uid === OWNER) return null;
  const [u, spent] = await Promise.all([getUser(rawKv(env), uid), env.PLATES_KV.get(spendKey(month))]);
  const cap = Number(u?.ai_cap_usd);
  return { spent: Number(spent) || 0, cap: Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_TESTER_CAP_USD };
}

/** This month's AI spend and cap. With `env`, a tester's server-side spend and cap also apply (the stricter wins). */
export async function monthUsage(sheets: Sheets, nowMs = Date.now(), env?: Env): Promise<{ total: number; count: number; cap: number; server_cap: boolean }> {
  const month = chicagoDate(new Date(nowMs), env ? tzOf(env) : undefined).slice(0, 7);
  const [usage, settings, limit] = await Promise.all([
    sheets.readTabs(['AIUsage']), sheets.readSettings(), env ? serverLimit(env, month) : Promise.resolve(null),
  ]);
  const rows = (usage.AIUsage?.rows ?? []).map((r) => r.data).filter((r) => String(r.date).startsWith(month));
  let total = rows.reduce((s, r) => s + (Number(r.cost_usd) || 0), 0);
  const capSetting = Number(settings.ai_monthly_cap_usd);
  let cap = Number.isFinite(capSetting) && settings.ai_monthly_cap_usd !== '' ? capSetting : 1;
  let serverCap = false;
  if (limit) {
    total = Math.max(total, limit.spent);
    if (limit.cap <= cap) { cap = limit.cap; serverCap = true; }
  }
  return { total, count: rows.length, cap, server_cap: serverCap };
}

/** Cleans the context the phone sends (only known fields, bounded sizes). */
export function cleanContext(raw: unknown): EstimateContext {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const num = (v: unknown, lo: number, hi: number) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : null; };
  const pick = <T extends string>(v: unknown, allowed: readonly T[]): T | '' => (allowed.includes(v as T) ? (v as T) : '');
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    source: pick(c.source, ['restaurant', 'cafeteria', 'homemade'] as const),
    place: str(c.place, 80),
    portion: pick(c.portion, ['small', 'regular', 'large'] as const),
    portionGrams: num(c.portionGrams, 1, 3000),
    oil: pick(c.oil, ['light', 'normal', 'heavy'] as const),
    plateIn: num(c.plateIn, 4, 20),
    hasSide: c.hasSide === true,
    knownPortions: list(c.knownPortions).slice(0, 15).flatMap((p) => {
      const g = num((p as Record<string, unknown>)?.grams, 1, 3000);
      const label = str((p as Record<string, unknown>)?.label, 80);
      return g && label ? [{ label, grams: g }] : [];
    }),
    ingredients: list(c.ingredients).slice(0, 20).flatMap((p) => {
      const name = str((p as Record<string, unknown>)?.name, 80);
      return name ? [{ name, grams: num((p as Record<string, unknown>)?.grams, 1, 3000) }] : [];
    }),
  };
}

export function cleanImages(raw: unknown): ImageIn[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 2) throw new HttpError(400, 'bad_images', 'Send a top-down photo (and optionally a side photo).');
  return raw.map((im, i) => {
    const o = im as Record<string, unknown>;
    if (typeof o?.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(o.data.slice(0, 200))) throw new HttpError(400, 'bad_images', `Photo ${i + 1} isn't a valid image.`);
    if (o.data.length > MAX_IMAGE_B64) throw new HttpError(413, 'image_too_large', `Photo ${i + 1} is too large.`);
    if (typeof o.media_type !== 'string' || !MEDIA.has(o.media_type)) throw new HttpError(400, 'bad_images', 'Photos must be JPEG, PNG or WebP.');
    return { data: o.data, media_type: o.media_type };
  });
}

export interface EstimateResult { items: AiItem[]; skipped: string[]; cost_usd: number; month_total: number; cap: number }

/** Calls Claude Haiku 5.5 (effort high: it looks harder at the photo; still well under a cent per scan) with structured JSON output, logs usage, returns validated items. */
export async function estimate(env: Env, sheets: Sheets, args: { description: string; images: ImageIn[]; context: EstimateContext }, nowMs = Date.now()): Promise<EstimateResult> {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(500, 'ai_not_configured', 'The Anthropic API key is not set on the backend yet.');
  const before = await monthUsage(sheets, nowMs, env);
  if (before.total >= before.cap) {
    const fix = before.server_cap ? 'ask the app owner to raise your limit' : 'raise the cap in Settings';
    throw new HttpError(429, 'ai_cap_reached', `This month's AI cap (${before.cap.toFixed(2)}) is used up. Use "Paste AI result" instead, or ${fix}.`, {
      month_total: before.total, cap: before.cap,
    });
  }

  const content: Anthropic.ContentBlockParam[] = [
    ...args.images.map((im): Anthropic.ImageBlockParam => ({
      type: 'image', source: { type: 'base64', media_type: im.media_type as 'image/jpeg', data: im.data },
    })),
    { type: 'text', text: [args.description ? `Food: ${args.description}` : 'Estimate the food in the photo(s).', contextText(args.context)].filter(Boolean).join('\n\n') },
  ];

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 45_000 });
  let msg: Anthropic.Message;
  try {
    msg = await client.messages.create({
      model: AI_MODEL,
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content }],
      output_config: { effort: 'high', format: { type: 'json_schema', schema: AI_RESULT_SCHEMA as unknown as Record<string, unknown> } },
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new HttpError(502, 'ai_key', 'Anthropic rejected the API key. Re-enter it with setup-secrets -- --anthropic.');
    if (err instanceof Anthropic.RateLimitError) throw new HttpError(429, 'ai_rate_limited', 'Anthropic is rate-limiting requests. Try again in a minute.');
    if (err instanceof Anthropic.BadRequestError) {
      const m = String(err.message);
      if (/credit balance/i.test(m)) throw new HttpError(402, 'ai_no_credit', 'Your Anthropic credit balance is empty. Add credit in the Claude Console.');
      throw new HttpError(502, 'ai_bad_request', `Anthropic refused the request: ${m.slice(0, 200)}`);
    }
    if (err instanceof Anthropic.APIError) throw new HttpError(502, 'ai_busy', 'Anthropic is busy or unavailable. Try again shortly.');
    throw err;
  }

  const cost = costUsd(msg.usage);
  if (uidOf(env) !== OWNER) {
    const key = spendKey(chicagoDate(new Date(nowMs), tzOf(env)).slice(0, 7));
    const spent = Number(await env.PLATES_KV.get(key)) || 0;
    await env.PLATES_KV.put(key, String(Math.round((spent + cost) * 1e6) / 1e6), { expirationTtl: 70 * 86_400 });
  }
  await sheets.append('AIUsage', [{
    date: chicagoDate(new Date(nowMs), tzOf(env)), request_id: msg.id, model: msg.model,
    input_tokens: msg.usage.input_tokens, output_tokens: msg.usage.output_tokens, cost_usd: Math.round(cost * 1e6) / 1e6,
  }], nowMs);

  if (msg.stop_reason === 'refusal') throw new HttpError(422, 'ai_refused', 'The AI declined this request. Try a different photo or description.');
  if (msg.stop_reason === 'max_tokens') throw new HttpError(502, 'ai_truncated', 'The AI answer was cut off. Try again.');
  const text = msg.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('');
  const v = validateAiResult(text);
  if (!v.ok) throw new HttpError(502, 'ai_bad_output', `The AI answer couldn't be read (${v.error}). Try again or enter it manually.`);
  return { items: v.items, skipped: v.skipped, cost_usd: cost, month_total: before.total + cost, cap: before.cap };
}
