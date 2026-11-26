"""Bot Chat /new — server half.

Registers ``/newchat``: run inside a bot's canonical "Bot Chat" it retires that
chat the way the core's archive does (the whole compression lineage is archived,
loses the canonical title and is un-hidden; every message is kept) and renames it
"Bot Chat (archived YYYY-MM-DD HH:MM)". The next open of the bot — the Desktop
Bots view, the phone app or a bot-to-bot delivery, all of which resolve the chat
by its exact title — gets a brand-new, empty Bot Chat.

``/new`` itself is a core built-in, and plugins cannot claim built-in names, so the
server command uses another name. In Hermes Desktop and the Webapp the desktop half
(``desktop/plugin.js``) makes plain ``/new`` and ``/reset`` do the full switch.
"""

from __future__ import annotations

import logging
from datetime import datetime

logger = logging.getLogger(__name__)

CANONICAL_TITLE = "Bot Chat"


def _archived_title(now: datetime | None = None) -> str:
    return f"{CANONICAL_TITLE} (archived {(now or datetime.now()).strftime('%Y-%m-%d %H:%M')})"


def _open_store():
    from hermes_constants import get_hermes_home
    from persistence_assembly import open_persistence, profile_scope

    home = get_hermes_home()
    return home, open_persistence(profile_scope(home=home), eager=True)


def _is_canonical(store, session_id: str) -> bool:
    """True when ``session_id`` belongs to the lineage that holds the canonical title."""
    holder = store.sessions.get_by_title(CANONICAL_TITLE)
    if holder is None:
        return False
    lineage = set(store.lineage.lineage(holder.session_id) or ()) | {holder.session_id}
    lineage.add(store.lineage.tip(holder.session_id))
    return session_id in lineage


def retire_bot_chat(session_id: str) -> tuple[bool, str]:
    """Archive and rename the canonical Bot Chat that ``session_id`` belongs to.

    Returns ``(retired, message)``. Never raises."""
    if not session_id:
        return False, "No session to start over from."
    try:
        home, store = _open_store()
    except Exception as exc:  # pragma: no cover - store unavailable
        logger.warning("bot-chat-new: store unavailable: %s", exc)
        return False, f"Session store unavailable: {exc}"
    try:
        if not _is_canonical(store, session_id):
            return False, ("This is not a Bot Chat, so /newchat does nothing here. "
                           "Use /new to start a new session.")
        tip = store.lineage.tip(session_id) or session_id
        change = store.sessions.set_archived(tip, True)
        try:
            from session_retention import emit_session_deleted
            emit_session_deleted(store.scope.profile_dir, change.archived_ids, reason="archive", primary=tip)
        except Exception:  # observers are best effort
            logger.debug("bot-chat-new: on_session_delete emit failed", exc_info=True)
        title = _archived_title()
        try:
            store.sessions.set_title(tip, title)
        except Exception:
            logger.debug("bot-chat-new: retitle failed", exc_info=True)
            title = "(untitled)"
        logger.info("bot-chat-new: retired Bot Chat %s as %r (%d rows archived)",
                    tip, title, len(change.archived_ids))
        return True, (f"Done. This conversation is archived as \"{title}\" with all its messages "
                      "(Sessions -> Archived). Reopen the bot to start a brand-new Bot Chat with "
                      "no previous context.")
    except Exception as exc:
        logger.warning("bot-chat-new: retire failed for %s", session_id, exc_info=True)
        return False, f"Could not start a new Bot Chat: {exc}"
    finally:
        try:
            store.close()
        except Exception:
            pass


def _newchat(raw_args: str = "", session_id: str | None = None, session_key: str | None = None, **_):
    _ok, message = retire_bot_chat(str(session_key or session_id or ""))
    return message


def register(ctx) -> None:
    ctx.register_command(
        "newchat",
        _newchat,
        description="In a Bot Chat: archive this conversation and start a fresh one (Telegram-style /new)",
    )
