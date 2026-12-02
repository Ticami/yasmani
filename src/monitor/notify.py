"""Envio de alertas por DM pela API REST do Discord (token só via variável de ambiente)."""
from __future__ import annotations

import os

import requests

from . import db
from .money import format_brl

API = "https://discord.com/api/v10"


def _headers() -> dict:
    token = os.environ.get("DISCORD_BOT_TOKEN")
    if not token:
        raise RuntimeError("DISCORD_BOT_TOKEN não definido")
    return {"Authorization": f"Bot {token}"}


def send_dm(user_id: str, content: str, http=requests) -> bool:
    """True se entregou; False se o usuário bloqueou DMs (403)."""
    r = http.post(f"{API}/users/@me/channels", json={"recipient_id": user_id}, headers=_headers(), timeout=15)
    if r.status_code in (400, 403):
        return False
    r.raise_for_status()
    cid = r.json()["id"]
    m = http.post(f"{API}/channels/{cid}/messages", json={"content": content}, headers=_headers(), timeout=15)
    if m.status_code == 403:
        return False
    m.raise_for_status()
    return True


def dispatch_pending(conn, send=send_dm) -> dict:
    stats = {"enviados": 0, "falhas": 0}
    rows = conn.execute(
        """SELECT a.id, a.preco_centavos, a.store_id, g.nome, w.user_id
           FROM alerts a JOIN games g ON g.id=a.game_id JOIN watches w ON w.id=a.watch_id
           WHERE a.status='pendente'""").fetchall()
    for r in rows:
        loja = db.STORES.get(r["store_id"], r["store_id"])
        msg = f"🎮 **{r['nome']}** está por **{format_brl(r['preco_centavos'])}** na {loja}."
        try:
            ok = send(r["user_id"], msg)
        except requests.RequestException:
            continue  # tenta de novo na próxima execução
        status = "enviado" if ok else "entrega_falhou"
        conn.execute("UPDATE alerts SET status=?, enviado_em=? WHERE id=?", (status, db.now_iso(), r["id"]))
        stats["enviados" if ok else "falhas"] += 1
    conn.commit()
    return stats
