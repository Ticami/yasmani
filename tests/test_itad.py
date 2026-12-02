"""Respostas de exemplo escritas à mão seguindo o openapi.json do ITAD (não são capturas reais)."""
import pytest

from monitor import db, watches
from monitor.collector import collect_itad
from monitor.itad import ItadClient, ItadError, parse_prices, store_key, to_centavos

SHOPS = [{"id": 61, "title": "Steam"}, {"id": 16, "title": "Epic Game Store"}, {"id": 24, "title": "Nuuvem"}]
MAP = {16: "epic", 24: "nuuvem"}


def deal(shop_id, amount, cut=0, moeda="BRL"):
    return {"shop": {"id": shop_id, "name": "x"}, "price": {"amount": amount, "amountInt": 0, "currency": moeda},
            "regular": {"amount": amount, "amountInt": 0, "currency": moeda}, "cut": cut, "url": "https://loja/x"}


class Resp:
    def __init__(self, data, status=200):
        self.data, self.status_code = data, status

    def json(self):
        return self.data


class FakeHttp:
    def __init__(self, rotas):
        self.rotas, self.calls = rotas, []

    def request(self, method, url, params=None, json=None, headers=None, timeout=None):
        self.calls.append((method, url, params, json, headers))
        r = self.rotas[(method, url.split("api.isthereanydeal.com")[1])]
        return r.pop(0) if isinstance(r, list) else r


def test_store_key_e_centavos():
    assert (store_key("Epic Game Store"), store_key("Nuuvem"), store_key("Steam")) == ("epic", "nuuvem", None)
    assert to_centavos(19.9) == 1990 and to_centavos(0.07) == 7 and to_centavos(1299.9) == 129990


def test_parse_ignora_outras_lojas_e_pega_menor_preco():
    payload = [{"id": "g1", "deals": [deal(61, 10), deal(16, 50.5, 20), deal(16, 40.1, 40), deal(24, 99.99)]}]
    r = {(p.store_id): p for p in parse_prices(payload, MAP)}
    assert set(r) == {"epic", "nuuvem"}
    assert (r["epic"].preco_centavos, r["epic"].desconto) == (4010, 40)
    assert r["nuuvem"].preco_centavos == 9999


def test_parse_moeda_errada_levanta():
    with pytest.raises(ItadError):
        parse_prices([{"id": "g1", "deals": [deal(16, 5, moeda="USD")]}], MAP)


def test_cliente_sem_chave_levanta():
    with pytest.raises(ItadError):
        ItadClient("")


def test_cliente_envia_chave_no_cabecalho_e_pais_br():
    http = FakeHttp({("GET", "/service/shops/v1"): Resp(SHOPS),
                     ("POST", "/games/prices/v3"): Resp([{"id": "g1", "deals": [deal(16, 20)]}])})
    c = ItadClient("segredo", http=http)
    m = c.shop_map()
    c.prices(["g1"], m)
    assert m == MAP
    assert all(call[4] == {"ITAD-API-Key": "segredo"} for call in http.calls)
    _, _, params, body, _ = http.calls[1]
    assert params["country"] == "BR" and set(params["shops"].split(",")) == {"16", "24"} and body == ["g1"]
    assert "segredo" not in str(http.calls[0][2]) + str(params)  # chave nunca na URL


def test_retentativa_em_5xx_e_sem_retentativa_em_4xx():
    http = FakeHttp({("GET", "/service/shops/v1"): [Resp({}, 503), Resp(SHOPS)]})
    esperas = []
    assert ItadClient("k", http=http, sleep=esperas.append).shop_map() == MAP and esperas == [2]
    http = FakeHttp({("GET", "/service/shops/v1"): [Resp({}, 401), Resp(SHOPS)]})
    with pytest.raises(ItadError):
        ItadClient("k", http=http, sleep=lambda s: None).shop_map()
    assert len(http.calls) == 1


def test_coleta_itad_grava_alerta_e_respeita_loja(tmp_path):
    conn = db.connect(f"sqlite:///{tmp_path}/t.db")
    g = db.upsert_game(conn, "Hollow Knight", 367520)
    watches.add_watch(conn, "u1", g, 2500)
    precos = [[deal(16, 40.00)], [deal(16, 22.50, 45)]]
    http = FakeHttp({("GET", "/service/shops/v1"): Resp(SHOPS),
                     ("POST", "/lookup/id/shop/61/v1"): Resp({"app/367520": "g1"}),
                     ("POST", "/games/prices/v3"): [Resp([{"id": "g1", "deals": d}]) for d in precos]})
    c = ItadClient("k", http=http)
    assert collect_itad(conn, c)["alertas"] == 0           # primeira coleta: sem cruzamento
    assert conn.execute("SELECT itad_id FROM games").fetchone()[0] == "g1"
    assert collect_itad(conn, c)["alertas"] == 1           # 40,00 -> 22,50 cruza o alvo de 25,00
    ultimo = db.last_price(conn, g, "epic")
    assert (ultimo["preco_centavos"], ultimo["fonte"]) == (2250, "itad")
    link = conn.execute("SELECT url FROM game_links WHERE game_id=? AND store_id='epic'", (g,)).fetchone()
    assert link["url"] == "https://loja/x"                 # link da loja guardado para a lista e o cartão


def test_so_coleta_jogos_acompanhados(tmp_path):
    from monitor.collector import tracked_game_ids, tracked_games
    conn = db.connect(f"sqlite:///{tmp_path}/t.db")
    g1 = db.upsert_game(conn, "Fixo", 1)
    watches.add_watch(conn, "u2", g1, 500)
    g2 = db.upsert_game(conn, "Acompanhado", 2)
    watches.add_watch(conn, "u1", g2, 1000)
    g3 = db.upsert_game(conn, "Ninguem quer", 3)
    assert {j["steam_app_id"] for j in tracked_games(conn)} == {1, 2}
    ids = tracked_game_ids(conn)
    assert ids == {g1, g2}
    http = FakeHttp({("GET", "/service/shops/v1"): Resp(SHOPS),
                     ("POST", "/lookup/id/shop/61/v1"): Resp({"app/1": "g1", "app/2": "g2"}),
                     ("POST", "/games/prices/v3"): Resp([])})
    collect_itad(conn, ItadClient("k", http=http), ids)
    assert conn.execute("SELECT itad_id FROM games WHERE id=?", (g3,)).fetchone()[0] is None
    assert sorted(http.calls[1][3]) == ["app/1", "app/2"]


def test_jogo_sem_steam_so_com_itad_e_coletado_em_epic_e_nuuvem(tmp_path):
    from monitor.collector import tracked_game_ids
    conn = db.connect(f"sqlite:///{tmp_path}/t.db")
    cur = conn.execute("INSERT INTO games(nome, nome_norm, steam_app_id, itad_id) VALUES (?,?,NULL,?) RETURNING id",
                       ("Exclusivo Epic", "exclusivo epic", "gx"))
    gid = cur.fetchone()["id"]
    conn.commit()
    watches.add_watch(conn, "u1", gid, 3000)
    http = FakeHttp({("GET", "/service/shops/v1"): Resp(SHOPS),
                     ("POST", "/games/prices/v3"): [Resp([{"id": "gx", "deals": [deal(16, 40.00)]}]),
                                                    Resp([{"id": "gx", "deals": [deal(16, 25.00, 37)]}])]})
    c = ItadClient("k", http=http)
    assert collect_itad(conn, c, tracked_game_ids(conn))["alertas"] == 0
    assert collect_itad(conn, c, tracked_game_ids(conn))["alertas"] == 1       # 40,00 -> 25,00 cruza o alvo de 30,00
    assert db.last_price(conn, gid, "epic")["preco_centavos"] == 2500
    assert not any("lookup" in call[1] for call in http.calls)                 # sem Steam: nada a procurar no lookup
