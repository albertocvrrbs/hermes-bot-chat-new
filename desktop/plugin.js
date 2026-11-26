// Bot Chat /new — Telegram-style /new for Hermes Bot Mode.
//
// In a bot's canonical "Bot Chat", the built-in hermes-bots plugin rewrites
// `/new` and `/reset` to `/compact`: same conversation, summarised context.
// This plugin runs BEFORE that middleware and does what Telegram's /new does
// instead:
//
//   1. archives the current Bot Chat (the whole compression lineage). Archiving
//      is the core's own "retire" path: the rows lose the canonical title, are
//      un-hidden, and every message is kept (Sessions -> Archived);
//   2. renames the archived chat "Bot Chat (archived YYYY-MM-DD HH:MM)" so it
//      is easy to find;
//   3. mints a fresh, empty canonical "Bot Chat" for the same bot and opens it
//      in the Bots workspace. The bot starts with zero prior context; the
//      phone app and bot-to-bot deliveries resolve the chat by title, so they
//      follow the new one.
//
// Anything that is not the canonical Bot Chat passes through untouched, so
// `/new` keeps its normal meaning everywhere else.
//
// No JSX, and only the three importable specifiers (desktop plugin contract).
import { host } from '@hermes/plugin-sdk'

const ID = 'bot-chat-new'
const CANONICAL_TITLE = 'Bot Chat'
// Exact commands only — `/new something` is left alone. `/newchat` is the
// server-side command name (Python half); handle it here too so Desktop and
// the phone behave the same.
const NEW_COMMAND = /^\/(new|reset|newchat)\s*$/i

// Per-call ceiling. A busy backend can take many seconds per RPC; without a
// ceiling a hung call would leave `inflight` set and swallow every later /new.
const RPC_TIMEOUT_MS = 45_000

let inflight = false

function withTimeout(promise, label, ms = RPC_TIMEOUT_MS) {
  let timer = null

  const timeout = new Promise((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)
  })

  return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timer))
}

function pad(n) {
  return String(n).padStart(2, '0')
}

function archivedTitle(now = new Date()) {
  const stamp =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}`

  return `${CANONICAL_TITLE} (archived ${stamp})`
}

function read(atomLike) {
  try {
    return atomLike && typeof atomLike.get === 'function' ? atomLike.get() : null
  } catch {
    return null
  }
}

// Route for a bot that lives on another registered connection (native Desktop
// with several sources). The Webapp has no Electron route inventory: there
// profileRoutes() throws and every call goes to the active gateway.
async function resolveRoute(profile) {
  if (typeof host.profileRoutes !== 'function' || typeof host.requestProfile !== 'function') {
    return null
  }

  let routes = []

  try {
    routes = (await withTimeout(host.profileRoutes(), 'profileRoutes', 15_000)) || []
  } catch {
    return null
  }

  const owner = read(host.state.focusedSessionOwner)
  const connectionId = String(owner?.connectionId || read(host.state.connectionId) || '')

  return (
    routes.find(r => r && r.profile === profile && (!connectionId || r.connectionId === connectionId)) || null
  )
}

function makeRpc(route) {
  return (method, params = {}) => {
    if (route) {
      const scoped = Object.prototype.hasOwnProperty.call(params, 'profile')
        ? { ...params, profile: route.targetProfile || route.profile }
        : params

      return withTimeout(
        host.requestProfile(route, method, scoped, RPC_TIMEOUT_MS, { spawnPriority: 'foreground' }),
        method
      )
    }

    return withTimeout(host.request(method, params), method)
  }
}

// Same owner key hermes-bots uses for the bot's workspace (routing.ts
// botWorkspaceOwnerKey): connection-qualified for source-scoped rows, the bare
// profile name otherwise.
function ownerKey(route, profile) {
  return route ? `bot:${route.connectionId}::${route.profile}` : `bot:${profile}`
}

async function findCanonical(rpc, profile, storedId) {
  const res = await rpc('session.list', {
    profile,
    title: CANONICAL_TITLE,
    include_hidden: true,
    limit: 200
  })

  const rows = Array.isArray(res?.sessions) ? res.sessions : []

  return (
    rows.find(row => {
      const title = String(row?.root_title || row?.title || '').trim()

      if (title !== CANONICAL_TITLE) {
        return false
      }

      return [row.id, row.resolved_id, row.session_id].filter(Boolean).map(String).includes(String(storedId))
    }) || null
  )
}

async function waitIdle(runtimeId, ms = 8000) {
  const deadline = Date.now() + ms

  while (Date.now() < deadline) {
    const busy = read(host.state.busyBySession) || {}

    if (!busy[runtimeId]) {
      return true
    }

    await new Promise(resolve => window.setTimeout(resolve, 250))
  }

  return false
}

async function startFreshBotChat() {
  const storedId = read(host.state.focusedStoredSessionId)
  const runtimeId = read(host.state.focusedSessionId)
  const profile = String(read(host.state.focusedSessionProfile) || 'default')

  if (!storedId) {
    return false
  }

  // Route inventory and the registry lookup are independent: run them side
  // by side (each can take seconds on a busy backend). The active-gateway
  // lookup is authoritative unless the bot lives on another connection.
  const activeConnection = String(read(host.state.connectionId) || '')
  const [route, activeLookup] = await Promise.all([
    resolveRoute(profile),
    findCanonical(makeRpc(null), profile, storedId).catch(() => null)
  ])
  const remote = Boolean(route && activeConnection && route.connectionId !== activeConnection)
  const rpc = makeRpc(route)
  const canonical = remote ? await findCanonical(rpc, profile, storedId) : activeLookup

  if (!canonical) {
    // Not a Bot Chat: let /new behave normally.
    return false
  }

  host.notify({
    kind: 'info',
    title: 'Starting a new Bot Chat',
    message: 'Archiving this conversation and opening a fresh one…'
  })

  // A running turn would keep writing into the chat we are about to retire.
  if (runtimeId && (read(host.state.busyBySession) || {})[runtimeId]) {
    try {
      await rpc('session.interrupt', { session_id: runtimeId })
    } catch {
      /* best effort */
    }

    await waitIdle(runtimeId)
  }

  // 1. Retire the old chat. Prefer the live runtime id (the gateway resolves
  //    it to the right store and lineage); fall back to the stored id.
  const archiveTarget = runtimeId || canonical.resolved_id || canonical.id
  await rpc('session.archive', { session_id: archiveTarget, profile, archived: true })

  // 2. Give the archived chat a findable name. Needs the live runtime; a
  //    failure here is cosmetic (the history is already safe).
  if (runtimeId) {
    try {
      await rpc('session.title', { session_id: runtimeId, title: archivedTitle() })
    } catch {
      /* untitled archived chat is still listed under Archived */
    }
  }

  // 3. Mint the new canonical Bot Chat exactly like hermes-bots does:
  //    born hidden, following the profile's current config, titled eagerly
  //    so the row exists before anything else can race it.
  try {
    const created = await rpc('session.create', {
      profile,
      title: CANONICAL_TITLE,
      hidden: true,
      follow_profile_config: true
    })

    const newRuntime = created?.session_id
    const newStored = created?.stored_session_id

    if (newRuntime) {
      await rpc('session.title', { session_id: newRuntime, title: CANONICAL_TITLE })
    }

    if (newStored && typeof host.openSession === 'function') {
      await host.openSession(newStored, {
        ...(route ? { route } : {}),
        profile,
        intent: 'main',
        keepAllProfilesScope: Boolean(route),
        workspaceMode: 'bots',
        workspaceOwnerKey: ownerKey(route, profile),
        tabTitle: CANONICAL_TITLE
      })
    }
  } catch (error) {
    // The old chat is already archived, so the bot has no Bot Chat right now;
    // opening the bot from the Bots list creates the fresh one.
    throw new Error(
      `The previous chat was archived, but opening the new one failed (${String(error?.message || error)}). ` +
        'Click the bot in the Bots list to open its fresh Bot Chat.'
    )
  }

  return true
}

export default {
  id: ID,
  name: 'Bot Chat /new',
  description: 'Makes /new and /reset in a Bot Chat start a fresh conversation (old one archived) instead of /compact.',
  register(ctx) {
    ctx.register({
      id: 'slash-new',
      area: 'composer.middleware',
      // Lower order runs first: ahead of hermes-bots' mention-middleware
      // (order 0), which would otherwise turn /new into /compact.
      order: -1000,
      data: {
        handler: async draft => {
          const text = String(draft?.text || '').trim()

          if (!NEW_COMMAND.test(text) || (draft?.attachments && draft.attachments.length)) {
            return draft
          }

          if (inflight) {
            host.notify({
              kind: 'info',
              title: 'Already on it',
              message: 'A new Bot Chat is still being prepared.'
            })

            return null
          }

          inflight = true

          try {
            const done = await startFreshBotChat()

            if (!done) {
              // Not a Bot Chat. `/newchat` is ours; elsewhere it falls to the
              // server command, which answers the same way.
              return draft
            }

            host.notify({
              kind: 'success',
              title: 'New conversation',
              message: 'Started a fresh Bot Chat. The previous one is kept under Sessions -> Archived.'
            })

            return null
          } catch (error) {
            host.notify({
              kind: 'error',
              title: 'Could not start a new Bot Chat',
              message: String(error?.message || error || 'unknown error')
            })

            // Swallow: falling through would compact the chat instead.
            return null
          } finally {
            inflight = false
          }
        }
      }
    })
  }
}
