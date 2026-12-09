"""
Honest Multi-Currency Aggregation & INR Normalization Helper.

Never blindly sums USD + EUR + GBP into a single '$' number!
Returns native currency buckets AND an INR equivalent based on Owner Settings FX rates.
"""

from __future__ import annotations

from typing import Any, Dict, Iterable, Tuple

from app.models import AppSettings


DEFAULT_RATES = {
    "USD": 84.5,
    "EUR": 91.5,
    "GBP": 107.0,
    "INR": 1.0,
}


def get_fx_rates(cfg: AppSettings | None) -> Dict[str, float]:
    if not cfg:
        return dict(DEFAULT_RATES)
    return {
        "USD": float(cfg.fx_usd_inr or 84.5),
        "EUR": float(cfg.fx_eur_inr or 91.5),
        "GBP": float(cfg.fx_gbp_inr or 107.0),
        "INR": 1.0,
    }


def to_inr(amount: float, currency: str, rates: Dict[str, float]) -> float:
    code = (currency or "USD").upper().strip()
    rate = rates.get(code, rates.get("USD", 84.5))
    return round(float(amount or 0.0) * rate, 2)


def aggregate_currencies(
    items: Iterable[Tuple[str, float]],
    rates: Dict[str, float],
) -> Dict[str, Any]:
    buckets: Dict[str, float] = {}
    total_inr = 0.0
    for currency, val in items:
        code = (currency or "USD").upper().strip()
        amt = float(val or 0.0)
        buckets[code] = round(buckets.get(code, 0.0) + amt, 2)
        total_inr += amt * rates.get(code, rates.get("USD", 84.5))
    return {
        "by_currency": dict(sorted(buckets.items())),
        "total_inr": round(total_inr, 2),
        "fx_rates": rates,
    }
