// Centralized group reply-mode resolution for new top-level Feishu/Lark group @mentions.
import { botLarkGroupReplyModeState, type Bot } from '../../shared/bot-types'
import {
  DEFAULT_LARK_GROUP_REPLY_MODE,
  type LarkGroupReplyMode,
  type LarkGroupReplyModeState
} from '../../shared/connector-bot-lark-contract'

export type LarkGroupReplyModeContext = {
  bot: Pick<Bot, 'larkGroupReplyMode' | 'larkGroupReplyOverrides'>
  appId: string
  chatId: string
}

export type LarkGroupReplyModeResolver = (context: LarkGroupReplyModeContext) => LarkGroupReplyMode

/** Resolves full reply-mode provenance (override, bot default, effective mode) for `(bot, appId, chatId)`. */
export function resolveLarkGroupReplyModeState(
  context: LarkGroupReplyModeContext
): LarkGroupReplyModeState {
  return botLarkGroupReplyModeState(context.bot, context.appId, context.chatId)
}

/** Resolves the effective group reply mode for a new main-chat @mention: per-(appId, chatId) override, else bot default. */
export function resolveLarkGroupReplyMode(context: LarkGroupReplyModeContext): LarkGroupReplyMode {
  return resolveLarkGroupReplyModeState(context).effective
}

export function normalizeLarkGroupReplyMode(
  mode: LarkGroupReplyMode | undefined
): LarkGroupReplyMode {
  return mode ?? DEFAULT_LARK_GROUP_REPLY_MODE
}
