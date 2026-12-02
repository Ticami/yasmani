"""Coleta: grava preço só quando muda (mais um ponto de vida por dia) e gera alertas."""
from __future__ import annotations

import logging
from datetime import datetime, timezone

from . import db
from .alerts import should_alert
from .steam import SteamError, SteamPrice, fetch_price

log = logging.getLogger("monitor.collector")


def _parse(ts: str | None) -> datetime | None:
    return datetime.fromisoformat(ts) if ts else None


def record_price(conn, game_id: int, store_id: str, preco: int, desconto: int, fonte: str,
                 agora: datetime | None = None) -> tuple[bool, int | None]:
    """Retorna (gravou, preço_anterior). Grava se mudou ou se o último ponto é de outro dia (UTC)."""
    agora = agora or datetime.now(timezone.utc)
    ultimo = db.last_price(conn, game_id, store_id)
    anterior = ultimo["preco_centavos"] if ultimo else None
    mudou = ultimo is None or anterior != preco
    outro_dia = ultimo is not None and _parse(ultimo["coletado_em"]).date() != agora.date()
    if mudou or outro_dia:
        conn.execute(
            "INSERT INTO prices(game_id, store_id, preco_centavos, moeda, desconto, coletado_em, fonte) "
            "VALUES (?,?,?,?,?,?,?)",
            (game_id, store_id, preco, "BRL", desconto, agora.isoformat(timespec="seconds"), fonte))
        conn.commit()
        return True, anterior
    return False, anterior


def create_alerts(conn, game_id: int, store_id: str, anterior: int | None, atual: int,
                  agora: datetime | None = None) -> list[int]:
    """Cria alertas pendentes para watches cujo alvo foi cruzado e que passam pelo anti-spam."""
    agora = agora or datetime.now(timezone.utc)
    criados = []
    watches = conn.execute("SELECT * FROM watches WHERE game_id=? AND ativo=1", (game_id,)).fetchall()
    for w in watches:
        lojas = {r["store_id"] for r in conn.execute(
            "SELECT store_id FROM user_stores WHERE discord_id=?", (w["user_id"],))} or set(db.STORES)
        if store_id not in lojas:
            continue
        if not should_alert(anterior, atual, w["alvo_centavos"], agora,
                            _parse(w["ultimo_alerta_em"]), w["ultimo_alerta_preco"]):
            continue
        cur = conn.execute(
            "INSERT INTO alerts(watch_id, game_id, store_id, preco_centavos, criado_em) VALUES (?,?,?,?,?) RETURNING id",
            (w["id"], game_id, store_id, atual, agora.isoformat(timespec="seconds")))
        conn.execute("UPDATE watches SET ultimo_alerta_em=?, ultimo_alerta_preco=? WHERE id=?",
                     (agora.isoformat(timespec="seconds"), atual, w["id"]))
        criados.append(cur.fetchone()["id"])
    conn.commit()
    return criados


def collect_steam(conn, jogos: list[dict], fetch=fetch_price) -> dict:
    """Coleta todos; falha de um jogo não derruba os outros."""
    stats = {"ok": 0, "gravados": 0, "alertas": 0, "erros": 0}
    for j in jogos:
        try:
            p: SteamPrice | None = fetch(j["steam_app_id"])
        except SteamError as exc:
            stats["erros"] += 1
            log.error("steam_erro app=%s msg=%s", j["steam_app_id"], exc)
            continue
        if p is None:
            log.info("steam_sem_preco app=%s", j["steam_app_id"])
            continue
        gid = db.upsert_game(conn, p.nome, p.app_id, p.capa_url)
        gravou, anterior = record_price(conn, gid, "steam", p.preco_centavos, p.desconto, "steam_appdetails")
        stats["ok"] += 1
        stats["gravados"] += int(gravou)
        if gravou:
            stats["alertas"] += len(create_alerts(conn, gid, "steam", anterior, p.preco_centavos))
    conn.commit()
    return stats
