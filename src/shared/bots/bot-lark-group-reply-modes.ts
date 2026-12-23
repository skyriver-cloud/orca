import * as z from 'zod'
import {
  BOT_MAX_LARK_GROUP_REPLY_OVERRIDES,
  DEFAULT_LARK_GROUP_REPLY_MODE,
  LARK_GROUP_REPLY_MODES,
  type LarkGroupReplyMode,
  type LarkGroupReplyModeState
} from '../connector-bot-lark-contract'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Per-(appId, chatId) explicit reply-mode overrides; absence means inherit the bot default. */
export type LarkGroupReplyOverrides = Record<string, Record<string, LarkGroupReplyMode>>

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
export const MAX_LARK_OVERRIDE_ID_LENGTH = 128

export function isValidLarkOverrideKey(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed.length > 0 &&
    trimmed.length === value.length &&
    trimmed.length <= MAX_LARK_OVERRIDE_ID_LENGTH &&
    !FORBIDDEN_RECORD_KEYS.has(value) &&
    !/\p{Cc}/u.test(value)
  )
}

function isLarkGroupReplyMode(value: unknown): value is LarkGroupReplyMode {
  return typeof value === 'string' && LARK_GROUP_REPLY_MODES.some((entry) => entry === value)
}

export function isPlainOverrideRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeOverrides(raw: unknown): LarkGroupReplyOverrides | undefined {
  if (!isPlainOverrideRecord(raw)) {
    return undefined
  }
  const out: LarkGroupReplyOverrides = {}
  for (const [appId, rawGroups] of Object.entries(raw)) {
    if (!isValidLarkOverrideKey(appId) || !isPlainOverrideRecord(rawGroups)) {
      continue
    }
    const groups: Record<string, LarkGroupReplyMode> = {}
    let count = 0
    for (const [chatId, rawMode] of Object.entries(rawGroups)) {
      if (count >= BOT_MAX_LARK_GROUP_REPLY_OVERRIDES) {
        break
      }
      if (!isValidLarkOverrideKey(chatId) || !isLarkGroupReplyMode(rawMode)) {
        continue
      }
      groups[chatId] = rawMode
      count += 1
    }
    if (count > 0) {
      out[appId] = groups
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Tolerates unknown/corrupt per-group values without dropping valid overrides or voiding the bot. */
export const LarkGroupReplyOverridesSchema = lazyZodSchema(() =>
  z
    .record(z.string(), z.unknown())
    .transform((raw) => sanitizeOverrides(raw))
    .optional()
    .catch(undefined)
)

export function botLarkGroupReplyOverridesForApp(
  overrides: LarkGroupReplyOverrides | undefined,
  appId: string
): Record<string, LarkGroupReplyMode> {
  if (!overrides || !Object.hasOwn(overrides, appId)) {
    return {}
  }
  return { ...overrides[appId] }
}

export function botLarkGroupReplyModeOverride(
  overrides: LarkGroupReplyOverrides | undefined,
  appId: string,
  chatId: string
): LarkGroupReplyMode | null {
  if (!overrides || !Object.hasOwn(overrides, appId)) {
    return null
  }
  const appOverrides = overrides[appId]
  if (!appOverrides || !Object.hasOwn(appOverrides, chatId)) {
    return null
  }
  return appOverrides[chatId] ?? null
}

export function resolveLarkGroupReplyModeState(
  bot:
    | {
        larkGroupReplyMode?: LarkGroupReplyMode
        larkGroupReplyOverrides?: LarkGroupReplyOverrides
      }
    | null
    | undefined,
  appId: string,
  chatId: string
): LarkGroupReplyModeState {
  const defaultMode = bot?.larkGroupReplyMode ?? DEFAULT_LARK_GROUP_REPLY_MODE
  const override = botLarkGroupReplyModeOverride(bot?.larkGroupReplyOverrides, appId, chatId)
  return {
    override,
    defaultMode,
    effective: override ?? defaultMode,
    inherited: override === null
  }
}
