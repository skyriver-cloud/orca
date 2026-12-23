import React, { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import {
  botLarkGroupReplyMode,
  botLarkGroupReplyModeState,
  botLarkGroupReplyOverridesForApp,
  larkMembersOf,
  type Bot,
  type BotLarkApp
} from '../../../../../shared/bot-types'
import {
  LARK_GROUP_REPLY_MODE_CHOICES,
  LARK_GROUP_REPLY_MODES,
  type ConnectorLarkGroup,
  type LarkGroupReplyMode,
  type LarkGroupReplyModeChoice
} from '../../../../../shared/connector-bot-lark-contract'
import { useBotConnectorPaged } from '../bot-connector-page'
import { BotConnectorCaption, BotConnectorSection } from '../bot-connector-people'
import { updateBotReporting } from '../bot-update-reporting'
import { SettingsInsetGroup } from '../settings-view/BotSettingsRows'

const OVERRIDE_ROW =
  'flex min-h-11 w-full min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2 text-[13px]'

export function LarkGroupReplyModeRow({
  bot,
  app,
  ready = true
}: {
  bot: Bot
  app: BotLarkApp
  ready?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const paged = useBotConnectorPaged()
  const [savingDefault, setSavingDefault] = useState(false)
  const [savingChats, setSavingChats] = useState<ReadonlySet<string>>(() => new Set())
  const [liveGroups, setLiveGroups] = useState<ConnectorLarkGroup[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    if (!ready) {
      setLiveGroups([])
      setLoadFailed(false)
      return
    }
    let active = true
    setLoadFailed(false)
    void botLarkCalls(bot.hostId)
      .people({ appId: app.appId, query: '' })
      .then((res) => {
        if (!active) {
          return
        }
        if (res.ok) {
          setLiveGroups(res.value.groups ?? [])
        } else {
          setLoadFailed(true)
        }
      })
      .catch(() => {
        if (active) {
          setLoadFailed(true)
        }
      })
    return () => {
      active = false
    }
  }, [app.appId, bot.hostId, ready, reloadTick])

  const mode = botLarkGroupReplyMode(bot)
  const label = t('bots.lark.connection.groupReplyModeLabel', 'New @mentions')

  const optionLabel = (choice: LarkGroupReplyMode): string =>
    choice === 'main_chat'
      ? t('bots.lark.connection.groupReplyModeMainChat', 'Reply in main chat')
      : t('bots.lark.connection.groupReplyModeThread', 'Reply in thread')

  const groups = useMemo(() => {
    const byId = new Map<string, string>()
    for (const group of liveGroups) {
      if (group.chatId) {
        byId.set(group.chatId, group.name || group.chatId)
      }
    }
    for (const member of larkMembersOf(bot.members, app.appId)) {
      if (member.kind === 'group' && !byId.has(member.id)) {
        byId.set(member.id, member.name || member.id)
      }
    }
    for (const chatId of Object.keys(botLarkGroupReplyOverridesForApp(bot, app.appId))) {
      if (!byId.has(chatId)) {
        byId.set(chatId, chatId)
      }
    }
    return [...byId.entries()]
      .map(([chatId, name]) => ({ chatId, name }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.chatId.localeCompare(b.chatId))
  }, [app.appId, bot, liveGroups])

  const handleDefaultChange = (next: string): void => {
    const choice = LARK_GROUP_REPLY_MODES.find((entry) => entry === next)
    if (!choice || choice === mode) {
      return
    }
    setSavingDefault(true)
    void updateBotReporting(bot, { larkGroupReplyMode: choice }).finally(() =>
      setSavingDefault(false)
    )
  }

  const handleGroupChange = (chatId: string, next: string): void => {
    const choice = LARK_GROUP_REPLY_MODE_CHOICES.find((entry) => entry === next)
    const currentChoice: LarkGroupReplyModeChoice =
      botLarkGroupReplyModeState(bot, app.appId, chatId).override ?? 'inherit'
    if (!choice || choice === currentChoice) {
      return
    }
    setSavingChats((prev) => {
      const copy = new Set(prev)
      copy.add(chatId)
      return copy
    })
    void updateBotReporting(bot, {
      setLarkGroupReplyMode: { appId: app.appId, chatId, mode: choice }
    }).finally(() => {
      setSavingChats((prev) => {
        if (!prev.has(chatId)) {
          return prev
        }
        const copy = new Set(prev)
        copy.delete(chatId)
        return copy
      })
    })
  }

  const inheritLabel = t('bots.lark.connection.groupReplyModeInherit', 'Inherit ({{mode}})', {
    mode: optionLabel(mode)
  })

  return (
    <BotConnectorSection title={t('bots.lark.connection.groupRepliesTitle', 'Group replies')}>
      <div className="mb-3 space-y-2.5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">{label}</span>
            <Select value={mode} disabled={savingDefault} onValueChange={handleDefaultChange}>
              <SelectTrigger size="xs" aria-label={label}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LARK_GROUP_REPLY_MODES.map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {optionLabel(choice)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              'bots.lark.connection.groupReplyModeHelp',
              'Applies to new @mentions in group main chats. Replies inside existing threads stay in their thread.'
            )}
          </p>
        </div>

        {groups.length > 0 ? (
          <div>
            <BotConnectorCaption
              title={t('bots.lark.connection.groupOverridesTitle', 'Per-group overrides')}
            />
            <SettingsInsetGroup
              className={paged ? '*:border *:border-border *:bg-card' : undefined}
            >
              {groups.map((group) => {
                const state = botLarkGroupReplyModeState(bot, app.appId, group.chatId)
                const currentChoice: LarkGroupReplyModeChoice = state.override ?? 'inherit'
                const isSaving = savingChats.has(group.chatId)
                return (
                  <div
                    key={group.chatId}
                    data-inset-row=""
                    data-lark-group-override={group.chatId}
                    className={OVERRIDE_ROW}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium leading-[18px]">
                        {group.name}
                      </span>
                      <span className="block truncate text-xs leading-4 text-muted-foreground">
                        {state.inherited
                          ? t(
                              'bots.lark.connection.groupOverrideInherited',
                              'Inheriting bot default'
                            )
                          : t('bots.lark.connection.groupOverridePinned', 'Pinned for this group')}
                      </span>
                    </span>
                    <Select
                      value={currentChoice}
                      disabled={isSaving}
                      onValueChange={(next) => handleGroupChange(group.chatId, next)}
                    >
                      <SelectTrigger
                        size="xs"
                        aria-label={t(
                          'bots.lark.connection.groupOverrideSelectAria',
                          'Reply mode for {{group}}',
                          { group: group.name }
                        )}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inherit">{inheritLabel}</SelectItem>
                        {LARK_GROUP_REPLY_MODES.map((choice) => (
                          <SelectItem key={choice} value={choice}>
                            {optionLabel(choice)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )
              })}
            </SettingsInsetGroup>
          </div>
        ) : null}

        {loadFailed ? (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {t('bots.lark.connection.groupOverridesLoadFailed', 'Could not load groups.')}
            </span>
            <Button size="xs" variant="outline" onClick={() => setReloadTick((tick) => tick + 1)}>
              {t('bots.whoCanAsk.retry', 'Try again')}
            </Button>
          </div>
        ) : null}
      </div>
    </BotConnectorSection>
  )
}
