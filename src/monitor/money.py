"""Valores monetários sempre em centavos (int). Nunca float."""
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP


def parse_brl(texto: str) -> int:
    """'R$ 1.299,90' / '20' / '20,5' -> centavos. Levanta ValueError se inválido."""
    limpo = str(texto).replace("R$", "").replace(" ", "").strip()
    if not limpo:
        raise ValueError("valor vazio")
    if "," in limpo:
        limpo = limpo.replace(".", "").replace(",", ".")
    try:
        valor = Decimal(limpo)
    except InvalidOperation as exc:
        raise ValueError(f"valor inválido: {texto!r}") from exc
    if valor < 0:
        raise ValueError("valor negativo")
    return int((valor * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def format_brl(centavos: int) -> str:
    reais, cts = divmod(int(centavos), 100)
    return f"R$ {reais:,}".replace(",", ".") + f",{cts:02d}"
