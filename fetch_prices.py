import json
import math
import os
import ssl
import urllib.request
from datetime import datetime, timezone

import certifi
import firebase_admin
from firebase_admin import credentials, firestore
import requests
import yfinance as yf

SSL_CTX = ssl.create_default_context(cafile=certifi.where())


def clean_float(val):
    try:
        f = float(val)
        return round(f, 2) if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def fetch_stock(sym: str) -> dict:
    try:
        closes = yf.Ticker(sym).history(period="3mo")["Close"].dropna()
        if closes.empty:
            return {"error": "No data"}
        ltp = clean_float(closes.iloc[-1])
        if ltp is None:
            return {"error": "NaN LTP"}
        prev = clean_float(closes.iloc[-2]) if len(closes) > 1 else ltp
        chg = round(((ltp - prev) / prev) * 100, 2) if prev not in (None, 0) else 0.0
        return {"ltp": ltp, "day_change_pct": chg}
    except Exception as exc:
        return {"error": str(exc)}


def fetch_mf(code: str) -> dict:
    try:
        url = f"https://api.mfapi.in/mf/{code}/latest"
        with urllib.request.urlopen(url, timeout=15, context=SSL_CTX) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        latest = (data.get("data") or [{}])[0]
        return {
            "scheme_name": (data.get("meta") or {}).get("scheme_name", code),
            "nav": clean_float(latest.get("nav")),
            "date": latest.get("date"),
        }
    except Exception as exc:
        return {"error": str(exc)}


def fetch_nse_ipos() -> list[dict]:
    """Best-effort live IPO fetch; returns [] on block/error instead of mock data."""
    headers = {
        "User-Agent": "Mozilla/5.0",
        "Accept": "application/json,text/plain,*/*",
        "Referer": "https://www.nseindia.com/market-data/all-upcoming-issues-ipo",
    }
    try:
        sess = requests.Session()
        sess.get("https://www.nseindia.com", headers=headers, timeout=10)
        resp = sess.get("https://www.nseindia.com/api/ipo-current-issue", headers=headers, timeout=12)
        if resp.status_code != 200:
            return []
        rows = resp.json() if isinstance(resp.json(), list) else []
        out = []
        for r in rows[:20]:
            out.append({
                "company_name": r.get("companyName") or r.get("symbol") or "Unknown",
                "board": r.get("series") or "Mainboard",
                "open_date": r.get("issueStartDate") or "",
                "close_date": r.get("issueEndDate") or "",
                "price_band": r.get("issuePrice") or "",
                "subscription": str(r.get("noOfTime") or ""),
            })
        return out
    except Exception:
        return []


def main():
    cred_dict = json.loads(os.environ["FIREBASE_SERVICE_ACCOUNT"])
    cred = credentials.Certificate(cred_dict)
    firebase_admin.initialize_app(cred)
    db = firestore.client()

    holdings_snap = db.collection("portfolio").document("holdings").get()
    holdings = holdings_snap.to_dict() if holdings_snap.exists else {}

    stock_syms = sorted({s["symbol"].strip().upper() for s in holdings.get("stocks", []) if s.get("symbol")})
    mf_codes = sorted({str(m["code"]).strip() for m in holdings.get("mfs", []) if m.get("code")})

    payload = {
        "stocks": {sym: fetch_stock(sym) for sym in stock_syms},
        "mfs": {code: fetch_mf(code) for code in mf_codes},
        "ipos": fetch_nse_ipos(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    db.collection("market_data").document("latest").set(payload, merge=True)
    print(f"Synced {len(stock_syms)} stocks, {len(mf_codes)} MFs, {len(payload['ipos'])} IPOs.")


if __name__ == "__main__":
    main()