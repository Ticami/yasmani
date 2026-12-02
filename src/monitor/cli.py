from __future__ import annotations

import argparse
import logging
import os
from pathlib import Path

from . import db
from .collector import collect_itad, collect_steam, create_standing_alerts, tracked_game_ids, tracked_games
from .itad import ItadClient, ItadError
from .money import format_brl
from .notify import dispatch_pending


def _db_url() -> str:
    url = os.environ.get("DATABASE_URL", "sqlite:///data/precos.db")
    if url.startswith("sqlite:///"):
        Path(url.removeprefix("sqlite:///")).parent.mkdir(parents=True, exist_ok=True)
    return url


def main(argv=None) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    p = argparse.ArgumentParser(prog="monitor")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("coletar", help="coleta preços dos jogos que alguém acompanha")
    sub.add_parser("enviar", help="envia alertas pendentes por DM")
    b = sub.add_parser("buscar", help="busca jogo por nome")
    b.add_argument("nome")
    args = p.parse_args(argv)

    conn = db.connect(_db_url())
    if args.cmd == "coletar":
        jogos = tracked_games(conn)  # só jogos com acompanhamento ativo
        print(collect_steam(conn, jogos))
        game_ids = tracked_game_ids(conn)
        chave = os.environ.get("ITAD_API_KEY")
        if chave:
            try:
                print(collect_itad(conn, ItadClient(chave), game_ids))
            except ItadError as exc:  # fonte fora do ar não derruba a Steam
                logging.getLogger("monitor").error("itad_erro %s", exc)
        else:
            logging.getLogger("monitor").info("ITAD_API_KEY ausente: Epic e Nuuvem não coletadas")
        print({"alertas_de_estado": create_standing_alerts(conn)})
    elif args.cmd == "enviar":
        print(dispatch_pending(conn))
    else:
        for g in db.search_games(conn, args.nome):
            partes = []
            for loja, nome in db.STORES.items():
                ultimo = db.last_price(conn, g["id"], loja)
                if ultimo:
                    partes.append(f"{nome}: {format_brl(ultimo['preco_centavos'])}")
            menor = db.lowest_price(conn, g["id"])
            menor_txt = format_brl(menor) if menor is not None else "-"
            print(f"{g['nome']}: {' · '.join(partes) or 'sem preço'} (menor visto: {menor_txt})")


if __name__ == "__main__":
    main()
