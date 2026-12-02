"""Cliente da API do IsThereAnyDeal (https://docs.isthereanydeal.com) para Epic e Nuuvem em BRL.

Chave só por variável de ambiente (ITAD_API_KEY), enviada no cabeçalho ITAD-API-Key.
Os IDs das lojas NÃO são fixos no código: são resolvidos por título via /service/shops/v1.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from decimal import Decimal

import requests

BASE = "https://api.isthereanydeal.com"
STEAM_SHOP_ID = 61  # exemplo "Steam (61)" da própria documentação
BATCH = 200  # máximo de jogos por chamada de preços


class ItadError(Exception):
    pass


@dataclass(frozen=True)
class ItadPrice:
    itad_id: str
    store_id: str          # id interno: "epic" | "nuuvem"
    preco_centavos: int
    desconto: int
    moeda: str
    url: str | None


def store_key(titulo: str) -> str | None:
    """Mapeia o título de loja do ITAD para o id interno."""
    t = titulo.lower()
    if "epic" in t:
        return "epic"
    if "nuuvem" in t:
        return "nuuvem"
    return None


def to_centavos(amount) -> int:
    return int((Decimal(str(amount)) * 100).quantize(Decimal(1)))


def parse_prices(payload: list[dict], shop_map: dict[int, str]) -> list[ItadPrice]:
    """Converte a resposta de /games/prices/v3. Mantém o menor preço por (jogo, loja).

    Lança ItadError se a moeda não for BRL (nunca gravar valor de outra moeda).
    """
    melhor: dict[tuple[str, str], ItadPrice] = {}
    for jogo in payload:
        for d in jogo.get("deals", []):
            loja = shop_map.get(int(d["shop"]["id"]))
            if loja is None:
                continue
            price = d["price"]
            if price.get("currency") != "BRL":
                raise ItadError(f"moeda inesperada {price.get('currency')!r} em {loja}")
            p = ItadPrice(jogo["id"], loja, to_centavos(price["amount"]), int(d.get("cut", 0)), "BRL", d.get("url"))
            k = (p.itad_id, p.store_id)
            if k not in melhor or p.preco_centavos < melhor[k].preco_centavos:
                melhor[k] = p
    return list(melhor.values())


class ItadClient:
    def __init__(self, api_key: str, http=requests, sleep=time.sleep, retries: int = 3):
        if not api_key:
            raise ItadError("ITAD_API_KEY não definido")
        self.http, self.sleep, self.retries = http, sleep, retries
        self.headers = {"ITAD-API-Key": api_key}

    def _call(self, method: str, path: str, params=None, json=None):
        for tentativa in range(self.retries):
            try:
                r = self.http.request(method, BASE + path, params=params, json=json, headers=self.headers, timeout=20)
                if r.status_code == 429 or r.status_code >= 500:
                    raise ItadError(f"HTTP {r.status_code}")
                if r.status_code >= 400:
                    raise ItadError(f"HTTP {r.status_code} em {path}")  # 4xx não adianta repetir
                return r.json()
            except (requests.RequestException, ValueError) as exc:
                erro = ItadError(f"falha em {path}: {exc}")
            except ItadError as exc:
                if str(exc).startswith("HTTP 4") and "HTTP 429" not in str(exc):
                    raise
                erro = exc
            if tentativa == self.retries - 1:
                raise erro
            self.sleep(2 ** (tentativa + 1))

    def shop_map(self, country: str = "BR") -> dict[int, str]:
        """{id_itad_da_loja: 'epic'|'nuuvem'} para as lojas que cobrimos."""
        out = {}
        for s in self._call("GET", "/service/shops/v1", params={"country": country}):
            k = store_key(s["title"])
            if k:
                out[int(s["id"])] = k
        return out

    def lookup_steam(self, app_ids: list[int]) -> dict[int, str]:
        """{steam_app_id: itad_id} (os não encontrados ficam de fora)."""
        keys = [f"app/{a}" for a in app_ids]
        res = self._call("POST", f"/lookup/id/shop/{STEAM_SHOP_ID}/v1", json=keys)
        return {int(k.split("/")[1]): v for k, v in res.items() if v}

    def prices(self, itad_ids: list[str], shop_map: dict[int, str], country: str = "BR") -> list[ItadPrice]:
        if not shop_map:
            return []
        out: list[ItadPrice] = []
        for i in range(0, len(itad_ids), BATCH):
            payload = self._call(
                "POST", "/games/prices/v3",
                params={"country": country, "shops": ",".join(map(str, shop_map)), "vouchers": "false"},
                json=itad_ids[i:i + BATCH])
            out += parse_prices(payload, shop_map)
        return out
