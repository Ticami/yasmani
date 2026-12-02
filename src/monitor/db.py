"""Camada de dados (SQLite). Só consultas parametrizadas; nada de SQL montado por concatenação."""
from __future__ import annotations

import sqlite3
import unicodedata
from datetime import datetime, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, nome TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY, nome TEXT NOT NULL, nome_norm TEXT NOT NULL,
  steam_app_id INTEGER UNIQUE, itad_id TEXT, capa_url TEXT);
CREATE TABLE IF NOT EXISTS prices (
  id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id),
  store_id TEXT NOT NULL REFERENCES stores(id), preco_centavos INTEGER NOT NULL,
  moeda TEXT NOT NULL DEFAULT 'BRL', desconto INTEGER NOT NULL DEFAULT 0,
  coletado_em TEXT NOT NULL, fonte TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_prices_lookup ON prices(game_id, store_id, coletado_em);
CREATE TABLE IF NOT EXISTS users (discord_id TEXT PRIMARY KEY, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_stores (
  discord_id TEXT NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
  store_id TEXT NOT NULL, PRIMARY KEY (discord_id, store_id));
CREATE TABLE IF NOT EXISTS watches (
  id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(discord_id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL REFERENCES games(id), alvo_centavos INTEGER,
  ativo INTEGER NOT NULL DEFAULT 1, ultimo_alerta_em TEXT, ultimo_alerta_preco INTEGER,
  UNIQUE (user_id, game_id));
CREATE TABLE IF NOT EXISTS game_links (
  game_id INTEGER NOT NULL REFERENCES games(id), store_id TEXT NOT NULL, url TEXT NOT NULL,
  PRIMARY KEY (game_id, store_id));
CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY, watch_id INTEGER REFERENCES watches(id) ON DELETE SET NULL,
  game_id INTEGER NOT NULL, store_id TEXT NOT NULL, preco_centavos INTEGER NOT NULL,
  criado_em TEXT NOT NULL, enviado_em TEXT, status TEXT NOT NULL DEFAULT 'pendente');
"""

STORES = {"steam": "Steam", "epic": "Epic Games", "nuuvem": "Nuuvem"}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def normalize(texto: str) -> str:
    sem_acento = unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode()
    return " ".join(sem_acento.lower().split())


class PgConn:
    """Adapta psycopg à interface usada aqui (placeholders '?', linhas como dict)."""

    def __init__(self, raw):
        self.raw = raw

    def execute(self, sql, args=()):
        cur = self.raw.cursor()
        cur.execute(sql.replace("?", "%s"), tuple(args))
        return cur

    def executemany(self, sql, seq):
        cur = self.raw.cursor()
        cur.executemany(sql.replace("?", "%s"), [tuple(a) for a in seq])
        return cur

    def commit(self):
        self.raw.commit()


def connect(url: str = "sqlite:///data/precos.db"):
    """sqlite:///caminho (testes/local) ou postgresql://... (produção, Neon/Supabase)."""
    if url.startswith(("postgres://", "postgresql://")):
        import psycopg
        from psycopg.rows import dict_row
        conn = PgConn(psycopg.connect(url, row_factory=dict_row))
        for stmt in SCHEMA.replace("INTEGER PRIMARY KEY", "SERIAL PRIMARY KEY").split(";"):
            if stmt.strip():
                conn.execute(stmt)
    else:
        path = url.removeprefix("sqlite:///")
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.executescript(SCHEMA)
    conn.executemany("INSERT INTO stores(id, nome) VALUES (?, ?) ON CONFLICT DO NOTHING", STORES.items())
    conn.commit()
    return conn


def upsert_game(conn, nome: str, steam_app_id: int | None, capa_url: str | None = None) -> int:
    row = conn.execute("SELECT id FROM games WHERE steam_app_id = ?", (steam_app_id,)).fetchone()
    if row:
        conn.execute("UPDATE games SET nome=?, nome_norm=?, capa_url=COALESCE(?, capa_url) WHERE id=?",
                     (nome, normalize(nome), capa_url, row["id"]))
        return row["id"]
    cur = conn.execute("INSERT INTO games(nome, nome_norm, steam_app_id, capa_url) VALUES (?,?,?,?) RETURNING id",
                       (nome, normalize(nome), steam_app_id, capa_url))
    return cur.fetchone()["id"]


def search_games(conn, termo: str, limit: int = 10):
    """Busca por nome sem acento/caixa, usando LIKE com curinga escapado."""
    t = normalize(termo).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return conn.execute(
        "SELECT * FROM games WHERE nome_norm LIKE ? ESCAPE '\\' ORDER BY nome LIMIT ?",
        (f"%{t}%", limit)).fetchall()


def last_price(conn, game_id: int, store_id: str):
    return conn.execute(
        "SELECT * FROM prices WHERE game_id=? AND store_id=? ORDER BY coletado_em DESC, id DESC LIMIT 1",
        (game_id, store_id)).fetchone()


def lowest_price(conn, game_id: int, store_id: str | None = None):
    sql = "SELECT MIN(preco_centavos) AS m FROM prices WHERE game_id=?"
    args: list = [game_id]
    if store_id:
        sql += " AND store_id=?"
        args.append(store_id)
    return conn.execute(sql, args).fetchone()["m"]


def get_config(conn, chave: str) -> str | None:
    """Valor de configuração (ex.: canal_alertas, gravado pelo /configurar do Worker)."""
    row = conn.execute("SELECT valor FROM config WHERE chave = ?", (chave,)).fetchone()
    return row["valor"] if row else None
