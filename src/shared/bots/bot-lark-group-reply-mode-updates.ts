import * as z from 'zod'
import {
  BOT_MAX_LARK_GROUP_REPLY_OVERRIDES,
  LarkGroupReplyModeChoiceSchema,
  type LarkGroupReplyModeChoice
} from '../connector-bot-lark-contract'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  isPlainOverrideRecord,
  isValidLarkOverrideKey,
  MAX_LARK_OVERRIDE_ID_LENGTH,
  type LarkGroupReplyOverrides
} from './bot-lark-group-reply-modes'

const OverrideKeySchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(MAX_LARK_OVERRIDE_ID_LENGTH)
    .refine(isValidLarkOverrideKey, 'Invalid identifier')
)

export const LarkGroupReplyModeOverrideUpdateSchema = lazyZodSchema(() =>
  z
    .object({
      appId: OverrideKeySchema,
      chatId: OverrideKeySchema,
      mode: LarkGroupReplyModeChoiceSchema
    })
    .strict()
)

export type LarkGroupReplyModeOverrideUpdate = z.infer<
  typeof LarkGroupReplyModeOverrideUpdateSchema
>

/**
 * Sets or clears one (appId, chatId) reply-mode override.
 * Explicit modes always persist even when equal to the current bot default so later default changes
 * never silently alter pinned groups; only `'inherit'` removes the override.
 */
export function applyLarkGroupReplyModeOverride(
  overrides: LarkGroupReplyOverrides | undefined,
  edit: { appId: string; chatId: string; mode: LarkGroupReplyModeChoice }
): LarkGroupReplyOverrides | undefined {
  const next: LarkGroupReplyOverrides = {}
  if (overrides) {
    for (const [appId, groups] of Object.entries(overrides)) {
      if (isValidLarkOverrideKey(appId) && isPlainOverrideRecord(groups)) {
        next[appId] = { ...groups }
      }
    }
  }
  const currentForApp = Object.hasOwn(next, edit.appId) ? { ...next[edit.appId] } : {}
  if (edit.mode === 'inherit') {
    delete currentForApp[edit.chatId]
    if (Object.keys(currentForApp).length > 0) {
      next[edit.appId] = currentForApp
    } else {
      delete next[edit.appId]
    }
    return Object.keys(next).length > 0 ? next : undefined
  }
  if (
    !Object.hasOwn(currentForApp, edit.chatId) &&
    Object.keys(currentForApp).length >= BOT_MAX_LARK_GROUP_REPLY_OVERRIDES
  ) {
    throw new Error(
      `Too many Feishu / Lark group reply overrides for this app (max ${BOT_MAX_LARK_GROUP_REPLY_OVERRIDES}).`
    )
  }
  currentForApp[edit.chatId] = edit.mode
  next[edit.appId] = currentForApp
  return next
}

export function pruneLarkGroupReplyOverrides(
  overrides: LarkGroupReplyOverrides | undefined,
  activeAppIds: ReadonlySet<string>
): LarkGroupReplyOverrides | undefined {
  if (!overrides) {
    return undefined
  }
  const next: LarkGroupReplyOverrides = {}
  for (const [appId, groups] of Object.entries(overrides)) {
    if (activeAppIds.has(appId) && Object.keys(groups).length > 0) {
      next[appId] = { ...groups }
    }
  }
  return Object.keys(next).length > 0 ? next : undefined
}
