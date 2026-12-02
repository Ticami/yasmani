"""Regras puras de alerta: cruzamento do alvo e anti-spam. Tudo em centavos."""
from __future__ import annotations

from datetime import datetime, timedelta

ANTISPAM = timedelta(hours=24)


def crossed_target(anterior: int | None, atual: int, alvo: int | None) -> bool:
    """Dispara quando o preço CRUZA o alvo (antes > alvo, agora <= alvo).

    Sem alvo (None) vale 'qualquer queda': atual < anterior.
    Sem preço anterior (a loja acabou de aparecer): avisa se o preço já está no alvo, porque quem acompanha
    quer saber de qualquer loja que tenha um preço bom; sem alvo não há como saber se foi queda.
    """
    if anterior is None:
        return alvo is not None and atual <= alvo
    if alvo is None:
        return atual < anterior
    return anterior > alvo and atual <= alvo


def antispam_ok(agora: datetime, ultimo_em: datetime | None, ultimo_preco: int | None, atual: int) -> bool:
    """Reavisa dentro de 24h só se o preço caiu de novo abaixo do último preço avisado."""
    if ultimo_em is None:
        return True
    if agora - ultimo_em >= ANTISPAM:
        return True
    return ultimo_preco is not None and atual < ultimo_preco


def should_alert(anterior, atual, alvo, agora, ultimo_em, ultimo_preco) -> bool:
    return crossed_target(anterior, atual, alvo) and antispam_ok(agora, ultimo_em, ultimo_preco, atual)
