// Real LarkHostService + FakeLarkServer tests for per-group Feishu reply-mode overrides (T1-T6).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer, type FakeLarkAppConfig } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'

const APP_A = 'cli_a1b2c3d4e5f60201'
const APP_B = 'cli_a1b2c3d4e5f60202'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

type RecordedDelivery = {
  kind: 'start' | 'send'
  externalId: string
  deliveryId: string
  text: string
  asker?: ConnectorAsker
}

describe('Lark per-group reply mode overrides (real LarkHostService + FakeLarkServer)', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-group-reply-overrides-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    if (service) {
      service.stop()
      await service.stateStore.flush()
      service = null
    }
    if (server) {
      await server.close()
      server = null
    }
    rmSync(dir, { recursive: true, force: true })
  })

  async function boot(options: {
    bots: Bot[]
    apps: (FakeLarkAppConfig & { botId: string; ownerOpenId: string; ownerName?: string })[]
  }) {
    server = new FakeLarkServer()
    for (const app of options.apps) {
      server.registerApp(app)
    }
    await server.start()

    const linked = new Set<string>()
    const deliveries: RecordedDelivery[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send calls.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        deliveryId: string,
        input: { prompt: string; asker?: ConnectorAsker }
      ) => {
        linked.add(key.externalId)
        deliveries.push({
          kind: 'start',
          externalId: key.externalId,
          deliveryId,
          text: input.prompt,
          asker: input.asker
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        deliveryId: string,
        msg: { text: string; asker?: ConnectorAsker }
      ) => {
        deliveries.push({
          kind: 'send',
          externalId: key.externalId,
          deliveryId,
          text: msg.text,
          asker: msg.asker
        })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    const outbox = makeFakeJournal()
    const liveBots = options.bots
    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => outbox.journal,
      getBots: () => liveBots,
      isEnabled: () => true
    })
    for (const app of options.apps) {
      await service.credentialStore.saveApp({
        botId: app.botId,
        appId: app.appId,
        appSecret: app.appSecret,
        region: 'feishu',
        botOpenId: app.botOpenId,
        botName: app.botName,
        ownerOpenId: app.ownerOpenId,
        ownerName: app.ownerName
      })
    }
    await service.start()
    for (const app of options.apps) {
      await server.waitForClient(app.appId)
    }
    return { server, service, deliveries, outbox, bots: liveBots }
  }

  function pushGroupMsg(
    srv: FakeLarkServer,
    params: {
      appId: string
      botOpenId: string
      botName: string
      chatId: string
      senderOpenId: string
      messageId: string
      text: string
      mention?: boolean
      extra?: Record<string, unknown>
    }
  ) {
    return srv.pushEvent(params.appId, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: params.senderOpenId }, sender_type: 'user' },
      message: {
        message_id: params.messageId,
        chat_id: params.chatId,
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: params.text }),
        ...(params.mention !== false
          ? {
              mentions: [
                { key: '@_user_1', id: { open_id: params.botOpenId }, name: params.botName }
              ]
            }
          : {}),
        ...params.extra
      }
    })
  }

  it('applies per-group overrides over bot default, follows default changes only for inheriting groups, keeps explicit same-as-default pins, and restores inheritance on clear', async () => {
    let bot = makeTestBot({
      id: 'bot-overrides',
      name: 'Scout',
      larkGroupReplyMode: 'thread',
      members: [
        { id: 'oc_grp_a', name: 'Group A', kind: 'group', source: 'lark', workspaceId: APP_A },
        { id: 'oc_grp_b', name: 'Group B', kind: 'group', source: 'lark', workspaceId: APP_A },
        { id: 'oc_grp_c', name: 'Group C', kind: 'group', source: 'lark', workspaceId: APP_A }
      ]
    })
    // Group A -> main_chat override; Group B -> inherit (no entry); Group C -> explicit thread pin (matches current default).
    bot = applyBotUpdates(bot, {
      setLarkGroupReplyMode: { appId: APP_A, chatId: 'oc_grp_a', mode: 'main_chat' }
    })
    bot = applyBotUpdates(bot, {
      setLarkGroupReplyMode: { appId: APP_A, chatId: 'oc_grp_c', mode: 'thread' }
    })

    const {
      server: srv,
      deliveries,
      bots
    } = await boot({
      bots: [bot],
      apps: [
        {
          appId: APP_A,
          appSecret: 'sec_ov_1',
          botId: bot.id,
          botOpenId: 'ou_bot_scout',
          botName: 'Scout',
          ownerOpenId: 'ou_owner',
          ownerName: 'Owner'
        }
      ]
    })

    const ask = (chatId: string, messageId: string, text: string) =>
      pushGroupMsg(srv, {
        appId: APP_A,
        botOpenId: 'ou_bot_scout',
        botName: 'Scout',
        chatId,
        senderOpenId: 'ou_owner',
        messageId,
        text
      })

    // T1: Bot default=thread, A=main_chat, B=inherit, C=pinned thread.
    await ask('oc_grp_a', 'om_t1_a', '@_user_1 hello A')
    await ask('oc_grp_b', 'om_t1_b', '@_user_1 hello B')
    await ask('oc_grp_c', 'om_t1_c', '@_user_1 hello C')
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))

    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t1_a')?.replyInThread
    ).toBe(false)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t1_b')?.replyInThread
    ).toBe(true)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t1_c')?.replyInThread
    ).toBe(true)

    // T2: Switch bot default from thread -> main_chat.
    // B (inheriting) follows to main_chat; A stays main_chat; C (explicitly pinned thread) stays thread.
    bots[0] = applyBotUpdates(bots[0]!, { larkGroupReplyMode: 'main_chat' })
    await ask('oc_grp_a', 'om_t2_a', '@_user_1 after default change A')
    await ask('oc_grp_b', 'om_t2_b', '@_user_1 after default change B')
    await ask('oc_grp_c', 'om_t2_c', '@_user_1 after default change C')
    await vi.waitFor(() => expect(deliveries).toHaveLength(6))

    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t2_a')?.replyInThread
    ).toBe(false)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t2_b')?.replyInThread
    ).toBe(false)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t2_c')?.replyInThread
    ).toBe(true)

    // T3: Switch bot default back to thread and revoke Group A's override -> A restores inheritance.
    bots[0] = applyBotUpdates(bots[0]!, { larkGroupReplyMode: 'thread' })
    bots[0] = applyBotUpdates(bots[0]!, {
      setLarkGroupReplyMode: { appId: APP_A, chatId: 'oc_grp_a', mode: 'inherit' }
    })
    await ask('oc_grp_a', 'om_t3_a_thread', '@_user_1 A after revoke')
    await vi.waitFor(() => expect(deliveries).toHaveLength(7))
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t3_a_thread')?.replyInThread
    ).toBe(true)

    // Subsequent default change to main_chat now affects A too, while C stays pinned to thread.
    bots[0] = applyBotUpdates(bots[0]!, { larkGroupReplyMode: 'main_chat' })
    await ask('oc_grp_a', 'om_t3_a_main', '@_user_1 A follows new default')
    await ask('oc_grp_c', 'om_t3_c_pinned', '@_user_1 C still pinned')
    await vi.waitFor(() => expect(deliveries).toHaveLength(9))
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t3_a_main')?.replyInThread
    ).toBe(false)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_t3_c_pinned')?.replyInThread
    ).toBe(true)
  })

  it('isolates per-group overrides across two bots in the same group and keeps existing threads in-thread while only changing new main-chat requests', async () => {
    let botA = makeTestBot({
      id: 'bot-iso-a',
      name: 'Alpha',
      larkGroupReplyMode: 'thread',
      members: [
        { id: 'oc_shared', name: 'Shared Room', kind: 'group', source: 'lark', workspaceId: APP_A }
      ]
    })
    const botB = makeTestBot({
      id: 'bot-iso-b',
      name: 'Beta',
      larkGroupReplyMode: 'thread',
      members: [
        { id: 'oc_shared', name: 'Shared Room', kind: 'group', source: 'lark', workspaceId: APP_B }
      ]
    })

    const {
      server: srv,
      service: svc,
      deliveries,
      outbox,
      bots
    } = await boot({
      bots: [botA, botB],
      apps: [
        {
          appId: APP_A,
          appSecret: 'sec_iso_a',
          botId: botA.id,
          botOpenId: 'ou_bot_alpha',
          botName: 'Alpha',
          ownerOpenId: 'ou_owner',
          ownerName: 'Owner',
          messagesById: {
            om_alpha_t1: [
              {
                message_id: 'om_alpha_t1',
                chat_id: 'oc_shared',
                msg_type: 'text',
                sender: { id: 'ou_owner', sender_type: 'user' },
                body: { content: JSON.stringify({ text: 'original thread question' }) }
              }
            ]
          },
          threadMessages: {
            omt_human_preexisting: [
              {
                message_id: 'om_human_seed',
                msg_type: 'text',
                create_time: '1700000000100',
                sender: { id: 'ou_owner', sender_type: 'user' },
                body: { content: JSON.stringify({ text: 'human topic seed' }) }
              }
            ]
          }
        },
        {
          appId: APP_B,
          appSecret: 'sec_iso_b',
          botId: botB.id,
          botOpenId: 'ou_bot_beta',
          botName: 'Beta',
          ownerOpenId: 'ou_owner',
          ownerName: 'Owner'
        }
      ]
    })

    // Start an existing thread with Alpha while Alpha inherits default=thread in oc_shared.
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_alpha_t1',
      text: '@_user_1 original thread question'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    const alphaThreadExtId = larkConversationExternalId(APP_A, 'omt_om_alpha_t1')
    expect(deliveries[0]!.externalId).toBe(alphaThreadExtId)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_alpha_t1')?.replyInThread
    ).toBe(true)

    // T4: Override ONLY Alpha in oc_shared to main_chat; Beta remains inheriting thread in the same group.
    botA = applyBotUpdates(bots[0]!, {
      setLarkGroupReplyMode: { appId: APP_A, chatId: 'oc_shared', mode: 'main_chat' }
    })
    bots[0] = botA

    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_alpha_main_new',
      text: '@_user_1 alpha new main-chat request'
    })
    await pushGroupMsg(srv, {
      appId: APP_B,
      botOpenId: 'ou_bot_beta',
      botName: 'Beta',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_beta_thread_new',
      text: '@_user_1 beta stays in thread'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_alpha_main_new')
        ?.replyInThread
    ).toBe(false)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_beta_thread_new')
        ?.replyInThread
    ).toBe(true)

    // T5a: Follow-up inside Alpha's existing thread omt_om_alpha_t1 STILL replies in-thread despite main_chat override.
    const opsBeforeThreadFollowup = srv.ops.length
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_alpha_t1_followup',
      text: 'continue inside original thread',
      mention: false,
      extra: {
        thread_id: 'omt_om_alpha_t1',
        root_id: 'om_alpha_t1',
        parent_id: 'om_alpha_t1'
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(4))
    expect(deliveries[3]!.externalId).toBe(alphaThreadExtId)
    outbox.rows.push({
      account: larkReplyAccount(APP_A),
      deliveryId: 'om_alpha_t1_followup',
      conversation: { source: 'lark', externalId: alphaThreadExtId },
      sessionId: 'sess_alpha_t1',
      epoch: 'ep_1',
      messageId: 'm_alpha_t1_2',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_alpha_t1_followup',
        prose: 'Kept in original thread.',
        tookMs: 150,
        filledAt: 1_700_000_010_000
      }
    })
    svc.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    const followupReplies = srv.ops
      .slice(opsBeforeThreadFollowup)
      .filter((op) => op.kind === 'reply' && op.targetId === 'om_alpha_t1')
    expect(followupReplies.length).toBeGreaterThanOrEqual(1)
    expect(followupReplies.every((op) => op.replyInThread === true)).toBe(true)

    // T5c: Main-timeline quote of om_alpha_t1 (no thread_id) is a new main-chat request -> uses Alpha's main_chat override.
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_alpha_quote_main',
      text: '@_user_1 follow-up from main timeline',
      extra: { parent_id: 'om_alpha_t1', root_id: 'om_alpha_t1' }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(5))
    expect(deliveries[4]!.externalId).toBe(larkConversationExternalId(APP_A, 'om_alpha_quote_main'))
    expect(deliveries[4]!.asker?.context).toEqual([
      { kind: 'quoted', name: 'Owner', text: 'original thread question' }
    ])
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_alpha_quote_main')
        ?.replyInThread
    ).toBe(false)

    // T6: Pre-existing human thread in main_chat-overridden group stays in-thread.
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_alpha_in_human_thread',
      text: '@_user_1 join human thread',
      extra: {
        thread_id: 'omt_human_preexisting',
        root_id: 'om_human_seed',
        parent_id: 'om_human_seed',
        create_time: '1700000000200'
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(6))
    expect(deliveries[5]!.externalId).toBe(
      larkConversationExternalId(APP_A, 'omt_human_preexisting')
    )
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_alpha_in_human_thread')
        ?.replyInThread
    ).toBe(true)

    // Flipping Alpha's oc_shared override to thread and Beta's to main_chat keeps both isolated.
    bots[0] = applyBotUpdates(bots[0]!, {
      setLarkGroupReplyMode: { appId: APP_A, chatId: 'oc_shared', mode: 'thread' }
    })
    bots[1] = applyBotUpdates(bots[1]!, {
      setLarkGroupReplyMode: { appId: APP_B, chatId: 'oc_shared', mode: 'main_chat' }
    })
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_alpha_switched_thread',
      text: '@_user_1 alpha now thread'
    })
    await pushGroupMsg(srv, {
      appId: APP_B,
      botOpenId: 'ou_bot_beta',
      botName: 'Beta',
      chatId: 'oc_shared',
      senderOpenId: 'ou_owner',
      messageId: 'om_beta_switched_main',
      text: '@_user_1 beta now main chat'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(8))
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_alpha_switched_thread')
        ?.replyInThread
    ).toBe(true)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_beta_switched_main')
        ?.replyInThread
    ).toBe(false)
  })
})
