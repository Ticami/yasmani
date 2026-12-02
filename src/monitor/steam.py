"""Coleta de preços da Steam (endpoint público não oficial appdetails, região BR)."""
from __future__ import annotations

import time
from dataclasses import dataclass

import requests

APPDETAILS = "https://store.steampowered.com/api/appdetails"


@dataclass(frozen=True)
class SteamPrice:
    app_id: int
    nome: str
    preco_centavos: int
    preco_inicial_centavos: int
    desconto: int
    moeda: str
    capa_url: str | None


class SteamError(Exception):
    pass


def parse_appdetails(app_id: int, payload: dict) -> SteamPrice | None:
    """Converte a resposta do appdetails. None = sem preço (grátis, indisponível ou sem venda)."""
    entry = payload.get(str(app_id))
    if not entry or not entry.get("success"):
        return None
    data = entry.get("data") or {}
    po = data.get("price_overview")
    if not po:
        return None
    moeda = po.get("currency")
    if moeda != "BRL":
        raise SteamError(f"moeda inesperada {moeda!r} para app {app_id}")
    return SteamPrice(
        app_id=app_id,
        nome=data.get("name", str(app_id)),
        preco_centavos=int(po["final"]),
        preco_inicial_centavos=int(po["initial"]),
        desconto=int(po.get("discount_percent", 0)),
        moeda=moeda,
        capa_url=data.get("header_image"),
    )


def fetch_price(app_id: int, session=None, retries: int = 3, sleep=time.sleep) -> SteamPrice | None:
    """Busca um app com retentativa de espera crescente. Respeita 429/5xx."""
    http = session or requests
    for tentativa in range(retries):
        try:
            r = http.get(APPDETAILS, params={"appids": app_id, "cc": "br", "l": "portuguese"}, timeout=15)
            if r.status_code == 429 or r.status_code >= 500:
                raise SteamError(f"HTTP {r.status_code}")
            r.raise_for_status()
            return parse_appdetails(app_id, r.json())
        except (requests.RequestException, SteamError, ValueError) as exc:
            if tentativa == retries - 1:
                raise SteamError(f"falha ao coletar app {app_id}: {exc}") from exc
            sleep(2 ** (tentativa + 1))
    return None
