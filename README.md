# Bot Chat /new for Hermes Agent

[![Follow @albertocvrrbs on X](https://img.shields.io/badge/Follow%20@albertocvrrbs-on%20X-000000?logo=x&logoColor=white&style=for-the-badge)](https://x.com/albertocvrrbs)

Makes `/new` in a [Hermes Agent](https://github.com/NousResearch/hermes-agent) **Bot Mode "Bot Chat"** work like Telegram's `/new`: you get a **fresh conversation with zero prior context**, and the previous one is **archived, not deleted**.

Out of the box, Bot Mode treats each bot's Bot Chat as one endless conversation, so `/new` and `/reset` there are rewritten to `/compact` (same chat, summarised context). That's a fine default, but sometimes you want a clean slate without a summary of what came before. This plugin gives you that.

## What `/new` does in a Bot Chat

1. **Archives the current Bot Chat**: the whole compression lineage, every message kept. It uses the core's own archive path, which also releases the canonical "Bot Chat" title.
2. **Renames it** `Bot Chat (archived YYYY-MM-DD HH:MM)` so it's easy to find under **Sessions → filter → Archived**. You can open it, read it, or unarchive it any time.
3. **Creates a new, empty Bot Chat** for the same bot and opens it in the Bots view. The bot answers with no previous context. Persistent memory and skills still apply, the same as after Telegram's `/new`.

`/reset` does the same. Anywhere else (regular sessions, group rooms), `/new` keeps its normal meaning. A running turn is interrupted first.

Because the phone app and bot-to-bot deliveries find the Bot Chat by its title, they follow the new chat as well.

## Two halves

| Half | File | What it covers |
|---|---|---|
| Desktop / Webapp | `desktop/plugin.js` | Composer middleware that runs **before** the built-in `hermes-bots` one and handles `/new`, `/reset` (and `/newchat`) in a Bot Chat: archive + rename + new chat + open it. |
| Backend | `__init__.py` | `/newchat` slash command for clients without the desktop half (for example the mobile app). It archives and renames the current Bot Chat; the next time the bot's chat is opened, a brand-new Bot Chat is created. `/new` itself is a core built-in, and plugins can't take over built-in names, so the server command needs a name of its own. |

## Install

### Hermes Webapp / web dashboard

```bash
hermes plugins install albertocvrrbs/hermes-bot-chat-new --enable
```

Reload the page, then turn the desktop half on once: **Capabilities → Plugins → Bot Chat /new → Desktop** switch. Hermes ships the desktop half of every agent+desktop package switched off until you enable it, and in the Webapp that choice is saved per browser. The `/newchat` server command loads the next time the backend starts (`hermes gateway restart`, or restart the dashboard service).

### Hermes Desktop

Click **[Install in Hermes](hermes://plugin/install?repo=albertocvrrbs/hermes-bot-chat-new&enable=1)**, or open `hermes://plugin/install?repo=albertocvrrbs/hermes-bot-chat-new&enable=1`. The app asks you to confirm and lets you pick which halves to install. With "Enable after install" checked, the desktop half is switched on too. Otherwise turn it on in **Capabilities → Plugins**.

If Desktop connects to a **remote** backend, install the plugin on the backend with the command above (for `/newchat`) and put the desktop half on your computer too. The deep link does that, or you can copy `desktop/plugin.js` to:

```
<HERMES_HOME>/desktop-plugins/bot-chat-new/plugin.js
```

`HERMES_HOME` defaults to `~/.hermes` on Linux and macOS, and to `%LOCALAPPDATA%\hermes` on Windows.

## How it works

- The desktop half registers a `composer.middleware` contribution with `order: -1000`, so it runs before `hermes-bots`' middleware (order 0) and cancels the send (returns `null`) once it has handled the command.
- It identifies the Bot Chat with the same registry lookup Bot Mode uses: `session.list` with `title: "Bot Chat"` and `include_hidden: true`, matched against the focused session's stored id or lineage tip.
- Then it runs `session.archive` → `session.title` → `session.create` (`title: "Bot Chat"`, `hidden: true`, `follow_profile_config: true`) → `session.title`, and opens the new chat with `host.openSession` in the Bots workspace. Bot Mode creates canonical chats with exactly these calls.
- Nothing in Hermes core is patched, so `hermes update` doesn't undo it.

## Uninstall

```bash
hermes plugins remove bot-chat-new
```

Your archived chats stay where they are.

## License

MIT
