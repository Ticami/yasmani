import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from monitor import db, watches
from monitor.alerts import antispam_ok, crossed_target, should_alert
from monitor.collector import collect_steam, create_alerts, record_price
from monitor.money import format_brl, parse_brl
from monitor.notify import dispatch_pending
from monitor.steam import SteamError, SteamPrice, parse_appdetails

FIX = Path(__file__).parent / "fixtures"
T0 = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)


@pytest.fixture
def conn(tmp_path):
    return db.connect(str(tmp_path / "t.db"))


# --- dinheiro em centavos ---
@pytest.mark.parametrize("txt,esperado", [("R$ 1.299,90", 129990), ("20", 2000), ("20,5", 2050), ("0,99", 99)])
def test_parse_brl(txt, esperado):
    assert parse_brl(txt) == esperado


@pytest.mark.parametrize("txt", ["", "abc", "-5"])
def test_parse_brl_invalido(txt):
    with pytest.raises(ValueError):
        parse_brl(txt)


def test_format_brl():
    assert format_brl(129990) == "R$ 1.299,90"
    assert format_brl(5) == "R$ 0,05"


# --- parsing Steam ---
def test_parse_appdetails_fixture():
    payload = json.loads((FIX / "appdetails_hollow_knight.json").read_text(encoding="utf-8"))
    p = parse_appdetails(367520, payload)
    assert (p.preco_centavos, p.preco_inicial_centavos, p.desconto, p.moeda) == (2349, 4699, 50, "BRL")


def test_parse_sem_preco_e_falha():
    assert parse_appdetails(1, {"1": {"success": False}}) is None
    assert parse_appdetails(1, {"1": {"success": True, "data": {"name": "Free"}}}) is None


def test_parse_moeda_errada_levanta():
    payload = {"1": {"success": True, "data": {"price_overview": {"currency": "USD", "initial": 1, "final": 1}}}}
    with pytest.raises(SteamError):
        parse_appdetails(1, payload)


# --- cruzamento do alvo ---
def test_cruza_alvo():
    assert crossed_target(3000, 2000, 2000) is True      # passou a <= alvo
    assert crossed_target(3000, 2500, 2000) is False     # caiu mas ainda acima
    assert crossed_target(1500, 1400, 2000) is False     # já estava abaixo: não cruzou
    assert crossed_target(None, 100, 2000) is True       # loja nova já no alvo: avisa
    assert crossed_target(None, 3000, 2000) is False     # loja nova ainda acima do alvo
    assert crossed_target(None, 100, None) is False      # sem alvo e sem anterior: não dá para saber se foi queda
    assert crossed_target(2001, 2000, 2000) is True      # fronteira em centavos


def test_qualquer_queda():
    assert crossed_target(3000, 2999, None) is True
    assert crossed_target(3000, 3000, None) is False
    assert crossed_target(3000, 3500, None) is False


# --- anti-spam ---
def test_antispam():
    assert antispam_ok(T0, None, None, 1000) is True
    assert antispam_ok(T0, T0 - timedelta(hours=2), 2000, 2000) is False   # mesmo preço em 24h
    assert antispam_ok(T0, T0 - timedelta(hours=2), 2000, 1500) is True    # caiu de novo
    assert antispam_ok(T0, T0 - timedelta(hours=25), 2000, 2000) is True   # passou 24h


def test_should_alert_combina_regras():
    assert should_alert(3000, 2000, 2000, T0, None, None) is True
    assert should_alert(3000, 2000, 2000, T0, T0 - timedelta(hours=1), 2000) is False


# --- gravação só quando muda ---
def test_record_price_so_quando_muda(conn):
    g = db.upsert_game(conn, "Jogo", 1)
    assert record_price(conn, g, "steam", 5000, 0, "t", T0) == (True, None)
    assert record_price(conn, g, "steam", 5000, 0, "t", T0 + timedelta(hours=1)) == (False, 5000)
    assert record_price(conn, g, "steam", 4000, 20, "t", T0 + timedelta(hours=2)) == (True, 5000)
    # ponto de vida no dia seguinte, mesmo sem mudança
    assert record_price(conn, g, "steam", 4000, 20, "t", T0 + timedelta(days=1))[0] is True


# --- busca ---
def test_busca_sem_acento_e_curinga(conn):
    db.upsert_game(conn, "Pokémon Quest", 10)
    db.upsert_game(conn, "Hades", 11)
    assert [g["nome"] for g in db.search_games(conn, "pokemon")] == ["Pokémon Quest"]
    assert db.search_games(conn, "%") == []   # curinga não vaza


# --- watches / fluxo completo ---
def test_limite_e_lojas(conn, monkeypatch):
    monkeypatch.setenv("MAX_WATCHES_PER_USER", "2")
    ids = [db.upsert_game(conn, f"J{i}", 100 + i) for i in range(3)]
    watches.add_watch(conn, "u1", ids[0], 1000)
    watches.add_watch(conn, "u1", ids[1], None)
    with pytest.raises(watches.WatchError):
        watches.add_watch(conn, "u1", ids[2], 1000)
    watches.add_watch(conn, "u1", ids[0], 900)  # atualizar não conta para o limite
    assert [w["alvo_centavos"] for w in watches.list_watches(conn, "u1")] == [900, None]
    assert watches.get_stores(conn, "u1") == ["epic", "nuuvem", "steam"]
    assert watches.set_stores(conn, "u1", ["epic"]) == ["epic"]
    with pytest.raises(watches.WatchError):
        watches.set_stores(conn, "u1", ["gog"])
    assert watches.remove_watch(conn, "u1", ids[1]) is True


def test_alerta_respeita_loja_escolhida(conn):
    g = db.upsert_game(conn, "Jogo", 1)
    watches.add_watch(conn, "u1", g, 2000)
    watches.set_stores(conn, "u1", ["epic"])
    assert create_alerts(conn, g, "steam", 3000, 1500, T0) == []
    assert len(create_alerts(conn, g, "epic", 3000, 1500, T0)) == 1


def test_coleta_gera_alerta_dm_e_antispam(conn):
    g = db.upsert_game(conn, "Hollow Knight", 367520)
    watches.add_watch(conn, "u1", g, 2500)
    preco = lambda c: SteamPrice(367520, "Hollow Knight", c, 4699, 0, "BRL", None)
    jogos = [{"steam_app_id": 367520}]
    collect_steam(conn, jogos, fetch=lambda _: preco(4699))             # base
    assert collect_steam(conn, jogos, fetch=lambda _: preco(2349))["alertas"] == 1   # cruzou
    assert collect_steam(conn, jogos, fetch=lambda _: preco(2349))["alertas"] == 0   # sem mudança
    enviados = []
    assert dispatch_pending(conn, send=lambda u, m, e=None: enviados.append((u, m)) or True)["enviados"] == 1
    assert enviados[0][0] == "u1" and "R$ 23,49" in enviados[0][1]
    assert dispatch_pending(conn, send=lambda u, m, e=None: True)["enviados"] == 0   # não reenvia


def test_dm_bloqueada_marca_entrega_falhou(conn):
    g = db.upsert_game(conn, "J", 1)
    watches.add_watch(conn, "u1", g, 2000)
    create_alerts(conn, g, "steam", 3000, 1000, T0)
    assert dispatch_pending(conn, send=lambda u, m, e=None: False)["falhas"] == 1
    assert conn.execute("SELECT status FROM alerts").fetchone()["status"] == "entrega_falhou"


def test_falha_de_um_jogo_nao_derruba_os_outros(conn):
    def fetch(app):
        if app == 1:
            raise SteamError("boom")
        return SteamPrice(app, "Ok", 1000, 1000, 0, "BRL", None)
    r = collect_steam(conn, [{"steam_app_id": 1}, {"steam_app_id": 2}], fetch=fetch)
    assert (r["erros"], r["ok"]) == (1, 1)


def test_apagar_meus_dados(conn):
    g = db.upsert_game(conn, "J", 1)
    watches.add_watch(conn, "u1", g, 2000)
    watches.delete_user_data(conn, "u1")
    assert watches.list_watches(conn, "u1") == []


def test_pgconn_traduz_placeholders():
    chamadas = []

    class Cur:
        def execute(self, sql, args): chamadas.append((sql, args))
        def executemany(self, sql, seq): chamadas.append((sql, seq))

    class Raw:
        def cursor(self): return Cur()

    db.PgConn(Raw()).execute("SELECT * FROM games WHERE id=? AND nome=?", (1, "x"))
    assert chamadas == [("SELECT * FROM games WHERE id=%s AND nome=%s", (1, "x"))]


def test_alerta_no_canal_marca_todos_os_interessados_numa_mensagem(conn):
    g = db.upsert_game(conn, "Balatro", 2379780)
    watches.add_watch(conn, "u1", g, 5000)
    watches.add_watch(conn, "u2", g, 5000)
    create_alerts(conn, g, "steam", 6000, 4499, T0)
    conn.execute("INSERT INTO config(chave, valor) VALUES ('canal_alertas', '999')")
    conn.commit()
    posts = []
    dms = []
    r = dispatch_pending(conn, send=lambda u, m, e=None: dms.append(u) or True,
                         post=lambda c, msg, users, e=None: posts.append((c, msg, users)) or True)
    assert r["enviados"] == 2 and dms == []
    assert len(posts) == 1                                   # uma mensagem só, não uma por pessoa
    canal, msg, users = posts[0][:3]
    assert canal == "999" and "R$ 44,99" in msg and "<@u1>" in msg and "<@u2>" in msg
    assert sorted(users) == ["u1", "u2"]                     # só eles podem ser marcados
    assert conn.execute("SELECT COUNT(*) AS c FROM alerts WHERE status='enviado'").fetchone()["c"] == 2


def test_canal_inacessivel_cai_para_dm(conn):
    g = db.upsert_game(conn, "J", 1)
    watches.add_watch(conn, "u1", g, 2000)
    create_alerts(conn, g, "steam", 3000, 1000, T0)
    conn.execute("INSERT INTO config(chave, valor) VALUES ('canal_alertas', '999')")
    conn.commit()
    dms = []
    r = dispatch_pending(conn, send=lambda u, m, e=None: dms.append(u) or True, post=lambda c, m, u, e=None: False)
    assert r["enviados"] == 1 and dms == ["u1"]


def test_embed_tem_capa_preco_antes_e_menor_visto(conn):
    from monitor.notify import build_embed
    e = build_embed("Balatro", "steam", 4499, 6000, 25, 4499, "https://img/capa.jpg", 2379780)
    campos = {f["name"]: f["value"] for f in e["fields"]}
    assert e["image"]["url"] == "https://img/capa.jpg" and e["url"].endswith("/app/2379780")
    assert "R$ 44,99" in campos["💰 Agora"] and "-25%" in campos["💰 Agora"]
    assert "R$ 60,00" in campos["📉 Antes"]
    assert "Menor preço já visto" in campos["📊 Menor já visto"]
    sem = build_embed("X", "epic", 5000, None, 0, 4000, None, None)   # sem histórico, sem capa, loja sem link
    assert "image" not in sem and "url" not in sem
    assert {f["name"] for f in sem["fields"]} == {"💰 Agora", "🏪 Loja", "📊 Menor já visto"}


def test_alerta_leva_embed_com_historico_real(conn):
    g = db.upsert_game(conn, "Balatro", 2379780, "https://img/capa.jpg")
    watches.add_watch(conn, "u1", g, 5000)
    collect_steam(conn, [{"steam_app_id": 2379780}], fetch=lambda _: SteamPrice(2379780, "Balatro", 6000, 6000, 0, "BRL", "https://img/capa.jpg"))
    collect_steam(conn, [{"steam_app_id": 2379780}], fetch=lambda _: SteamPrice(2379780, "Balatro", 4499, 6000, 25, "BRL", "https://img/capa.jpg"))
    enviados = []
    dispatch_pending(conn, send=lambda u, m, e=None: enviados.append(e) or True)
    campos = {f["name"]: f["value"] for f in enviados[0]["fields"]}
    assert "R$ 60,00" in campos["📉 Antes"] and enviados[0]["image"]["url"] == "https://img/capa.jpg"


def test_aviso_de_estado_quando_a_loja_ja_esta_no_alvo(conn):
    from monitor.collector import create_standing_alerts
    g = db.upsert_game(conn, "Lies of P", 1)
    watches.add_watch(conn, "u1", g, 12495)
    record_price(conn, g, "steam", 19990, 0, "t")
    record_price(conn, g, "nuuvem", 9990, 50, "t")          # já abaixo do alvo, em outra loja
    assert create_standing_alerts(conn) == 1
    a = conn.execute("SELECT store_id, preco_centavos FROM alerts").fetchone()
    assert (a["store_id"], a["preco_centavos"]) == ("nuuvem", 9990)
    assert create_standing_alerts(conn) == 0                # só uma vez
    watches.set_stores(conn, "u2", ["steam"])
    watches.add_watch(conn, "u2", g, 12495)
    assert create_standing_alerts(conn) == 0                # u2 só quer Steam, que está acima do alvo
