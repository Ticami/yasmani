from __future__ import annotations

import argparse
import json
import logging
import os
from pathlib import Path

from . import db
from .collector import collect_steam
from .money import format_brl
from .notify import dispatch_pending


def _db_path() -> str:
    url = os.environ.get("DATABASE_URL", "sqlite:///data/precos.db")
    if not url.startswith("sqlite:///"):
        raise SystemExit("Nesta fase só SQLite é suportado (DATABASE_URL=sqlite:///caminho).")
    path = url.removeprefix("sqlite:///")
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    return path


def main(argv=None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    p = argparse.ArgumentParser(prog="monitor")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("coletar", help="coleta preços da Steam")
    c.add_argument("--jogos", default="data/games.json")
    sub.add_parser("enviar", help="envia alertas pendentes por DM")
    b = sub.add_parser("buscar", help="busca jogo por nome")
    b.add_argument("nome")
    args = p.parse_args(argv)

    conn = db.connect(_db_path())
    if args.cmd == "coletar":
        jogos = json.loads(Path(args.jogos).read_text(encoding="utf-8"))
        print(collect_steam(conn, jogos))
    elif args.cmd == "enviar":
        print(dispatch_pending(conn))
    else:
        for g in db.search_games(conn, args.nome):
            ultimo = db.last_price(conn, g["id"], "steam")
            preco = format_brl(ultimo["preco_centavos"]) if ultimo else "sem preço"
            menor = db.lowest_price(conn, g["id"])
            menor_txt = format_brl(menor) if menor is not None else "-"
            print(f"{g['nome']}: {preco} (menor visto: {menor_txt})")


if __name__ == "__main__":
    main()
