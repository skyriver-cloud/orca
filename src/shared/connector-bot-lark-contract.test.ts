import { describe, expect, it } from 'vitest'
import {
  LARK_GROUP_MSG_SCOPE,
  LARK_SETUP_TENANT_SCOPES,
  larkEndpoints,
  larkPermissionsImportJson
} from './connector-bot-lark-contract'
import {
  BotSchema,
  botLarkApps,
  botLarkGroupReplyMode,
  botLarkGroupReplyModeState
} from './bot-types'
import { stampBotLinkOwners } from './bot-link-owners'
import { applyBotUpdates, BotUpdate } from './rpc-contract/bots-params'
import { conversationPlaceText } from './connectors/external-conversation-link'

function baseBotRecord() {
  return {
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local' as const,
    folder: 'scout',
    folderWorkspaceId: 'folder:scout',
    agent: 'claude' as const,
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('Feishu / Lark contracts and bot schema', () => {
  it('maps feishu and lark regions to their official hosts', () => {
    expect(larkEndpoints('feishu')).toEqual({
      region: 'feishu',
      openApiBaseUrl: 'https://open.feishu.cn',
      accountsBaseUrl: 'https://accounts.feishu.cn',
      consoleUrl: 'https://open.feishu.cn/app',
      adminConsoleUrl: 'https://feishu.cn/admin'
    })
    expect(larkEndpoints('lark')).toEqual({
      region: 'lark',
      openApiBaseUrl: 'https://open.larksuite.com',
      accountsBaseUrl: 'https://accounts.larksuite.com',
      consoleUrl: 'https://open.larksuite.com/app',
      adminConsoleUrl: 'https://www.larksuite.com/admin'
    })
  })

  it('includes im:message.group_msg in setup scopes and manual import JSON without extra tenant or contact scopes', () => {
    expect(LARK_SETUP_TENANT_SCOPES).toContain(LARK_GROUP_MSG_SCOPE)
    expect(LARK_SETUP_TENANT_SCOPES).not.toContain('tenant:tenant:readonly')
    expect(LARK_SETUP_TENANT_SCOPES).not.toContain('contact:user.base:readonly')
    const parsed: unknown = JSON.parse(larkPermissionsImportJson())
    expect(parsed).toEqual({
      scopes: {
        tenant: [...LARK_SETUP_TENANT_SCOPES],
        user: []
      }
    })
  })

  it('preserves backward compatibility for BotSchema without larkApps and drops malformed larkApps', () => {
    const legacy = BotSchema.parse(baseBotRecord())
    expect(legacy.larkApps).toBeUndefined()
    expect(botLarkApps(legacy)).toEqual([])

    const withApp = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        {
          appId: 'cli_testapp00000001',
          region: 'feishu',
          botName: 'Scout',
          tenantName: 'Acme',
          ownerOpenId: 'ou_testowner000001',
          ownerName: 'Ada'
        }
      ]
    })
    expect(botLarkApps(withApp)).toHaveLength(1)
    expect(botLarkApps(withApp)[0]?.region).toBe('feishu')

    const malformed = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [{ appId: 'cli_testapp00000001', region: 'invalid-region' }]
    })
    expect(malformed.larkApps).toBeUndefined()
  })

  it('defaults larkGroupReplyMode to thread for legacy/malformed bots and round-trips valid modes', () => {
    const legacy = BotSchema.parse(baseBotRecord())
    expect(legacy.larkGroupReplyMode).toBeUndefined()
    expect(botLarkGroupReplyMode(legacy)).toBe('thread')

    const mainChat = BotSchema.parse({ ...baseBotRecord(), larkGroupReplyMode: 'main_chat' })
    expect(mainChat.larkGroupReplyMode).toBe('main_chat')
    expect(botLarkGroupReplyMode(mainChat)).toBe('main_chat')

    const malformed = BotSchema.parse({ ...baseBotRecord(), larkGroupReplyMode: 'invalid_mode' })
    expect(malformed.larkGroupReplyMode).toBeUndefined()
    expect(botLarkGroupReplyMode(malformed)).toBe('thread')

    expect(
      BotUpdate.safeParse({ botId: 'bot-scout', updates: { larkGroupReplyMode: 'main_chat' } })
        .success
    ).toBe(true)
    expect(
      BotUpdate.safeParse({ botId: 'bot-scout', updates: { larkGroupReplyMode: 'thread' } }).success
    ).toBe(true)
    expect(
      BotUpdate.safeParse({ botId: 'bot-scout', updates: { larkGroupReplyMode: 'invalid' } })
        .success
    ).toBe(false)
  })

  it('round-trips per-group reply overrides, pins explicit same-as-default choices, clears on inherit, sanitizes corrupt keys, and prunes on app removal', () => {
    const legacy = BotSchema.parse(baseBotRecord())
    expect(legacy.larkGroupReplyOverrides).toBeUndefined()
    expect(botLarkGroupReplyModeState(legacy, 'cli_a', 'oc_1')).toEqual({
      override: null,
      defaultMode: 'thread',
      effective: 'thread',
      inherited: true
    })

    // Malformed nested entries and prototype keys are dropped while valid overrides survive.
    const sanitized = BotSchema.parse({
      ...baseBotRecord(),
      larkGroupReplyOverrides: {
        cli_a: { oc_valid: 'main_chat', oc_bad: 'invalid', __proto__: 'main_chat' },
        cli_empty: { oc_bad: 'nope' },
        constructor: { oc_1: 'main_chat' }
      }
    })
    expect(sanitized.larkGroupReplyOverrides).toEqual({
      cli_a: { oc_valid: 'main_chat' }
    })

    // Explicitly pinning a mode equal to the current bot default still persists an override.
    const pinnedSameAsDefault = applyBotUpdates(legacy, {
      setLarkGroupReplyMode: { appId: 'cli_a', chatId: 'oc_pin', mode: 'thread' }
    })
    expect(pinnedSameAsDefault.larkGroupReplyOverrides).toEqual({
      cli_a: { oc_pin: 'thread' }
    })
    const afterDefaultChange = applyBotUpdates(pinnedSameAsDefault, {
      larkGroupReplyMode: 'main_chat'
    })
    expect(botLarkGroupReplyModeState(afterDefaultChange, 'cli_a', 'oc_pin')).toEqual({
      override: 'thread',
      defaultMode: 'main_chat',
      effective: 'thread',
      inherited: false
    })
    expect(botLarkGroupReplyModeState(afterDefaultChange, 'cli_a', 'oc_other')).toEqual({
      override: null,
      defaultMode: 'main_chat',
      effective: 'main_chat',
      inherited: true
    })

    // Selecting inherit clears the override and removes empty maps cleanly.
    const cleared = applyBotUpdates(afterDefaultChange, {
      setLarkGroupReplyMode: { appId: 'cli_a', chatId: 'oc_pin', mode: 'inherit' }
    })
    expect(cleared.larkGroupReplyOverrides).toBeUndefined()
    expect(botLarkGroupReplyModeState(cleared, 'cli_a', 'oc_pin')).toEqual({
      override: null,
      defaultMode: 'main_chat',
      effective: 'main_chat',
      inherited: true
    })

    // BotUpdate strict validation accepts valid choices and rejects invalid/prototype keys.
    expect(
      BotUpdate.safeParse({
        botId: 'bot-scout',
        updates: {
          setLarkGroupReplyMode: { appId: 'cli_a', chatId: 'oc_1', mode: 'inherit' }
        }
      }).success
    ).toBe(true)
    expect(
      BotUpdate.safeParse({
        botId: 'bot-scout',
        updates: {
          setLarkGroupReplyMode: { appId: 'cli_a', chatId: 'constructor', mode: 'main_chat' }
        }
      }).success
    ).toBe(false)
    expect(
      BotUpdate.safeParse({
        botId: 'bot-scout',
        updates: {
          setLarkGroupReplyMode: { appId: 'cli_a', chatId: 'oc_1', mode: 'invalid' }
        }
      }).success
    ).toBe(false)
  })

  it('prunes Lark Who can ask members and group reply overrides when their larkApp is removed and stamps link owners', () => {
    const existing = BotSchema.parse({
      ...baseBotRecord(),
      larkApps: [
        { appId: 'cli_testapp00000001', region: 'lark' },
        { appId: 'cli_testapp00000002', region: 'feishu' }
      ],
      larkGroupReplyOverrides: {
        cli_testapp00000001: { oc_1: 'main_chat' },
        cli_testapp00000002: { oc_2: 'thread' }
      },
      members: [
        { id: 'ou_member1', name: 'Sam', source: 'lark', workspaceId: 'cli_testapp00000001' },
        { id: 'ou_member2', name: 'Lin', source: 'lark', workspaceId: 'cli_testapp00000002' },
        { id: 'U123', name: 'Pat', source: 'slack', workspaceId: 'T1' }
      ]
    })

    const updated = applyBotUpdates(existing, {
      larkApps: [{ appId: 'cli_testapp00000002', region: 'feishu' }]
    })
    expect(updated.members).toEqual([
      { id: 'ou_member2', name: 'Lin', source: 'lark', workspaceId: 'cli_testapp00000002' },
      { id: 'U123', name: 'Pat', source: 'slack', workspaceId: 'T1' }
    ])
    expect(updated.larkGroupReplyOverrides).toEqual({
      cli_testapp00000002: { oc_2: 'thread' }
    })

    const stamped = stampBotLinkOwners(existing, updated, () => 'orca_user_1')
    expect(botLarkApps(stamped)[0]?.ownerUserId).toBe('orca_user_1')
  })

  it('formats Lark conversation place text as a thread', () => {
    expect(conversationPlaceText({ source: 'lark', place: 'Engineering' })).toBe(
      'the Feishu / Lark thread in Engineering'
    )
  })
})
