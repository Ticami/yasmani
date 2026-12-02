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


def tracked_games(conn) -> list[dict]:
    """Jogos com acompanhamento ativo. Jogo que ninguém acompanha não é coletado (nada de custo à toa)."""
    rows = conn.execute(
        "SELECT DISTINCT g.steam_app_id FROM games g JOIN watches w ON w.game_id = g.id "
        "WHERE w.ativo = 1 AND g.steam_app_id IS NOT NULL").fetchall()
    return [{"steam_app_id": r["steam_app_id"]} for r in rows]


def tracked_game_ids(conn) -> set[int]:
    """Ids dos jogos com acompanhamento ativo (inclui os que não existem na Steam, só em Epic/Nuuvem)."""
    return {r["game_id"] for r in conn.execute("SELECT DISTINCT game_id FROM watches WHERE ativo = 1").fetchall()}


def collect_itad(conn, client, game_ids: set[int] | None = None) -> dict:
    """Epic e Nuuvem via ITAD. Falha do ITAD não afeta a coleta da Steam (o chamador captura ItadError).

    game_ids limita a coleta a esses jogos (None = todos os do banco)."""
    stats = {"ok": 0, "gravados": 0, "alertas": 0, "sem_loja": 0}
    shop_map = client.shop_map("BR")
    if "nuuvem" not in shop_map.values():
        log.warning("itad_sem_nuuvem: a Nuuvem não apareceu na lista de lojas do ITAD para BR")
    stats["sem_loja"] = 2 - len(set(shop_map.values()))
    jogos = conn.execute("SELECT id, steam_app_id, itad_id FROM games").fetchall()
    if game_ids is not None:
        jogos = [j for j in jogos if j["id"] in game_ids]
    faltam = [j["steam_app_id"] for j in jogos if not j["itad_id"] and j["steam_app_id"]]
    if faltam:
        for app_id, itad_id in client.lookup_steam(faltam).items():
            conn.execute("UPDATE games SET itad_id=? WHERE steam_app_id=?", (itad_id, app_id))
        conn.commit()
    por_itad = {r["itad_id"]: r["id"] for r in conn.execute("SELECT id, itad_id FROM games WHERE itad_id IS NOT NULL")
                if game_ids is None or r["id"] in game_ids}
    for p in client.prices(list(por_itad), shop_map, "BR"):
        gid = por_itad[p.itad_id]
        gravou, anterior = record_price(conn, gid, p.store_id, p.preco_centavos, p.desconto, "itad")
        if p.url:
            conn.execute(
                "INSERT INTO game_links(game_id, store_id, url) VALUES (?,?,?) "
                "ON CONFLICT (game_id, store_id) DO UPDATE SET url = excluded.url", (gid, p.store_id, p.url))
        stats["ok"] += 1
        stats["gravados"] += int(gravou)
        if gravou:
            stats["alertas"] += len(create_alerts(conn, gid, p.store_id, anterior, p.preco_centavos))
    conn.commit()
    return stats


def create_standing_alerts(conn, agora: datetime | None = None) -> int:
    """Quem acompanha um jogo com alvo e ainda não foi avisado recebe o aviso se alguma das suas lojas JÁ está
    no alvo (preço que existia antes de o acompanhamento começar, ou que só apareceu depois em outra loja)."""
    agora = agora or datetime.now(timezone.utc)
    total = 0
    for w in conn.execute("SELECT * FROM watches WHERE ativo=1 AND alvo_centavos IS NOT NULL "
                          "AND ultimo_alerta_em IS NULL").fetchall():
        lojas = {r["store_id"] for r in conn.execute(
            "SELECT store_id FROM user_stores WHERE discord_id=?", (w["user_id"],))} or set(db.STORES)
        no_alvo = []
        for loja in sorted(lojas):
            ultimo = db.last_price(conn, w["game_id"], loja)
            if ultimo and ultimo["preco_centavos"] <= w["alvo_centavos"]:
                no_alvo.append((ultimo["preco_centavos"], loja))
        if not no_alvo:
            continue
        preco, loja = min(no_alvo)
        conn.execute("INSERT INTO alerts(watch_id, game_id, store_id, preco_centavos, criado_em) VALUES (?,?,?,?,?)",
                     (w["id"], w["game_id"], loja, preco, agora.isoformat(timespec="seconds")))
        conn.execute("UPDATE watches SET ultimo_alerta_em=?, ultimo_alerta_preco=? WHERE id=?",
                     (agora.isoformat(timespec="seconds"), preco, w["id"]))
        total += 1
    conn.commit()
    return total
