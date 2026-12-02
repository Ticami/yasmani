"""Envio de alertas pela API REST do Discord: no canal de promoções (marcando quem quer) ou por DM.

Token só via variável de ambiente."""
from __future__ import annotations

import os
from datetime import datetime, timezone

import requests

from . import db
from .money import format_brl

API = "https://discord.com/api/v10"


def _headers() -> dict:
    token = os.environ.get("DISCORD_BOT_TOKEN")
    if not token:
        raise RuntimeError("DISCORD_BOT_TOKEN não definido")
    return {"Authorization": f"Bot {token}"}


def send_dm(user_id: str, content: str, embed: dict | None = None, http=requests) -> bool:
    """True se entregou; False se o usuário bloqueou DMs (403)."""
    r = http.post(f"{API}/users/@me/channels", json={"recipient_id": user_id}, headers=_headers(), timeout=15)
    if r.status_code in (400, 403):
        return False
    r.raise_for_status()
    cid = r.json()["id"]
    corpo = {"content": content, **({"embeds": [embed]} if embed else {})}
    m = http.post(f"{API}/channels/{cid}/messages", json=corpo, headers=_headers(), timeout=15)
    if m.status_code == 403:
        return False
    m.raise_for_status()
    return True


def post_channel(channel_id: str, content: str, user_ids: list[str], embed: dict | None = None, http=requests) -> bool:
    """Publica no canal marcando só esses usuários (allowed_mentions). False se o bot não pode escrever lá."""
    body = {"content": content, "allowed_mentions": {"parse": [], "users": user_ids},
            **({"embeds": [embed]} if embed else {})}
    r = http.post(f"{API}/channels/{channel_id}/messages", json=body, headers=_headers(), timeout=15)
    if r.status_code in (403, 404):
        return False
    r.raise_for_status()
    return True


COR = 0x00D68F  # verde-água da identidade do bot


def build_embed(nome: str, store_id: str, atual: int, anterior: int | None, desconto: int, menor: int | None,
                capa: str | None, app_id: int | None, url: str | None = None) -> dict:
    """Cartão do alerta: capa do jogo, preço novo, preço de antes, desconto e menor preço já visto."""
    loja = db.STORES.get(store_id, store_id)
    agora = f"**{format_brl(atual)}**" + (f"  `-{desconto}%`" if desconto else "")
    campos = [{"name": "💰 Agora", "value": agora, "inline": True}]
    if anterior is not None and anterior != atual:
        campos.append({"name": "📉 Antes", "value": f"~~{format_brl(anterior)}~~", "inline": True})
    campos.append({"name": "🏪 Loja", "value": loja, "inline": True})
    if menor is not None:
        historico = ("🔥 **Menor preço já visto!**" if anterior is not None and atual <= menor
                     else f"{format_brl(menor)}")
        campos.append({"name": "📊 Menor já visto", "value": historico, "inline": False})
    embed = {
        "author": {"name": "Monitor de Preços · Alerta"},
        "title": f"🎮 {nome}"[:256],
        "description": "O preço chegou ao que você queria. Corra antes que suba! ⏳",
        "color": COR,
        "fields": campos,
        "footer": {"text": "Preços em reais · Steam e IsThereAnyDeal"},
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    if store_id == "steam" and app_id:
        embed["url"] = f"https://store.steampowered.com/app/{app_id}"
    elif url:
        embed["url"] = url
    if capa:
        embed["image"] = {"url": capa}
    return embed


def _historico(conn, game_id: int, store_id: str) -> tuple[int | None, int | None]:
    """(preço anterior ao atual, menor preço já gravado) para o jogo nessa loja."""
    ult = conn.execute("SELECT preco_centavos FROM prices WHERE game_id=? AND store_id=? "
                       "ORDER BY coletado_em DESC, id DESC LIMIT 2", (game_id, store_id)).fetchall()
    anterior = ult[1]["preco_centavos"] if len(ult) > 1 else None
    menor = conn.execute("SELECT MIN(preco_centavos) AS m FROM prices WHERE game_id=? AND store_id=?",
                         (game_id, store_id)).fetchone()["m"]
    return anterior, menor


def _link(conn, game_id: int, store_id: str) -> str | None:
    row = conn.execute("SELECT url FROM game_links WHERE game_id=? AND store_id=?", (game_id, store_id)).fetchone()
    return row["url"] if row else None


def _desconto(conn, game_id: int, store_id: str) -> int:
    row = conn.execute("SELECT desconto FROM prices WHERE game_id=? AND store_id=? "
                       "ORDER BY coletado_em DESC, id DESC LIMIT 1", (game_id, store_id)).fetchone()
    return int(row["desconto"]) if row else 0


def _mark(conn, alert_id: int, ok: bool) -> None:
    conn.execute("UPDATE alerts SET status=?, enviado_em=? WHERE id=?",
                 ("enviado" if ok else "entrega_falhou", db.now_iso(), alert_id))


def dispatch_pending(conn, send=send_dm, post=post_channel) -> dict:
    """Se houver canal de alertas configurado, publica lá (um aviso por jogo/loja/preço marcando todos os
    interessados); se o canal falhar ou não existir, cai para DM individual."""
    stats = {"enviados": 0, "falhas": 0}
    rows = conn.execute(
        """SELECT a.id, a.preco_centavos, a.store_id, a.game_id, g.nome, g.capa_url, g.steam_app_id, w.user_id
           FROM alerts a JOIN games g ON g.id=a.game_id JOIN watches w ON w.id=a.watch_id
           WHERE a.status='pendente' ORDER BY a.id""").fetchall()
    canal = db.get_config(conn, "canal_alertas")
    grupos: dict[tuple, list] = {}
    for r in rows:
        grupos.setdefault((r["nome"], r["store_id"], r["preco_centavos"]), []).append(r)
    for (nome, store_id, preco), membros in grupos.items():
        loja = db.STORES.get(store_id, store_id)
        msg = f"🎮 **{nome}** está por **{format_brl(preco)}** na {loja}."
        m0 = membros[0]
        anterior, menor = _historico(conn, m0["game_id"], store_id)
        embed = build_embed(nome, store_id, preco, anterior, _desconto(conn, m0["game_id"], store_id), menor,
                            m0["capa_url"], m0["steam_app_id"], _link(conn, m0["game_id"], store_id))
        if canal:
            users = list(dict.fromkeys(m["user_id"] for m in membros))
            try:
                if post(canal, " ".join(f"<@{u}>" for u in users) + " " + msg, users, embed):
                    for m in membros:
                        _mark(conn, m["id"], True)
                    stats["enviados"] += len(membros)
                    continue
            except requests.RequestException:
                continue  # tenta de novo na próxima execução
        for m in membros:
            try:
                ok = send(m["user_id"], msg, embed)
            except requests.RequestException:
                continue
            _mark(conn, m["id"], ok)
            stats["enviados" if ok else "falhas"] += 1
    conn.commit()
    return stats
