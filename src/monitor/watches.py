"""Regras dos comandos /acompanhar, /lista, /remover, /lojas e /apagar-meus-dados."""
from __future__ import annotations

import os

from .db import STORES, now_iso


class WatchError(Exception):
    pass


def max_watches() -> int:
    return int(os.environ.get("MAX_WATCHES_PER_USER", "25"))


def ensure_user(conn, discord_id: str) -> None:
    conn.execute("INSERT INTO users(discord_id, criado_em) VALUES (?,?) ON CONFLICT DO NOTHING", (str(discord_id), now_iso()))


def add_watch(conn, discord_id: str, game_id: int, alvo_centavos: int | None) -> None:
    if alvo_centavos is not None and alvo_centavos <= 0:
        raise WatchError("O preço-alvo deve ser maior que zero.")
    ensure_user(conn, discord_id)
    existe = conn.execute("SELECT id FROM watches WHERE user_id=? AND game_id=?", (discord_id, game_id)).fetchone()
    if not existe:
        total = conn.execute("SELECT COUNT(*) c FROM watches WHERE user_id=? AND ativo=1", (discord_id,)).fetchone()["c"]
        if total >= max_watches():
            raise WatchError(f"Limite de {max_watches()} jogos acompanhados atingido.")
    conn.execute(
        """INSERT INTO watches(user_id, game_id, alvo_centavos, ativo) VALUES (?,?,?,1)
           ON CONFLICT(user_id, game_id) DO UPDATE SET alvo_centavos=excluded.alvo_centavos, ativo=1""",
        (discord_id, game_id, alvo_centavos))
    conn.commit()


def list_watches(conn, discord_id: str):
    return conn.execute(
        """SELECT w.id, g.nome, w.alvo_centavos FROM watches w JOIN games g ON g.id=w.game_id
           WHERE w.user_id=? AND w.ativo=1 ORDER BY g.nome""", (discord_id,)).fetchall()


def remove_watch(conn, discord_id: str, game_id: int) -> bool:
    cur = conn.execute("DELETE FROM watches WHERE user_id=? AND game_id=?", (discord_id, game_id))
    conn.commit()
    return cur.rowcount > 0


def set_stores(conn, discord_id: str, lojas: list[str]) -> list[str]:
    invalidas = [l for l in lojas if l not in STORES]
    if invalidas:
        raise WatchError(f"Loja desconhecida: {', '.join(invalidas)}.")
    ensure_user(conn, discord_id)
    conn.execute("DELETE FROM user_stores WHERE discord_id=?", (discord_id,))
    conn.executemany("INSERT INTO user_stores(discord_id, store_id) VALUES (?,?)", [(discord_id, l) for l in set(lojas)])
    conn.commit()
    return get_stores(conn, discord_id)


def get_stores(conn, discord_id: str) -> list[str]:
    """Sem escolha registrada = todas as lojas (padrão)."""
    rows = conn.execute("SELECT store_id FROM user_stores WHERE discord_id=?", (discord_id,)).fetchall()
    return sorted(r["store_id"] for r in rows) or sorted(STORES)


def delete_user_data(conn, discord_id: str) -> None:
    conn.execute("DELETE FROM users WHERE discord_id=?", (discord_id,))
    conn.commit()
