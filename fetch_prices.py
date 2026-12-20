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
    
def fetch_stock_chart_fallback(sym: str) -> dict:
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=6mo&interval=1d"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "application/json",
    }
    resp = requests.get(url, headers=headers, timeout=15)
    if resp.status_code != 200:
        return {"error": f"Chart HTTP {resp.status_code}"}
    result = ((resp.json().get("chart") or {}).get("result") or [None])[0]
    if not result:
        return {"error": "Chart empty result"}
    closes = [
        c for c in (((result.get("indicators") or {}).get("quote") or [{}])[0].get("close") or [])
        if isinstance(c, (int, float)) and math.isfinite(c)
    ]
    if not closes:
        return {"error": "Chart no closes"}
    ltp = clean_float(closes[-1])
    prev = clean_float(closes[-2]) if len(closes) > 1 else ltp
    chg = round(((ltp - prev) / prev) * 100, 2) if prev not in (None, 0) else 0.0
    return {"ltp": ltp, "day_change_pct": chg, "source": "yahoo_chart"}

def fetch_stock(sym: str) -> dict:
    clean = sym.strip().strip('"').strip("'").upper()
    candidates = [clean]
    if clean.endswith(".NS"):
        candidates.append(clean[:-3] + ".BO")

    last_res = {"error": "No data"}
    for ticker in candidates:
        # 1. Try yfinance
        try:
            closes = yf.Ticker(ticker).history(period="3mo")["Close"].dropna()
            if not closes.empty:
                ltp = clean_float(closes.iloc[-1])
                if ltp is not None:
                    prev = clean_float(closes.iloc[-2]) if len(closes) > 1 else ltp
                    chg = round(((ltp - prev) / prev) * 100, 2) if prev not in (None, 0) else 0.0
                    return {"ltp": ltp, "day_change_pct": chg, "source": f"yfinance:{ticker}"}
        except Exception as exc:
            print(f"[yfinance error] {ticker}: {exc}")

        # 2. Try Yahoo chart fallback
        try:
            res = fetch_stock_chart_fallback(ticker)
            if "ltp" in res:
                res["source"] = f"yahoo_chart:{ticker}"
                return res
            last_res = res
        except Exception as exc:
            last_res = {"error": str(exc)}

        if clean.startswith("SGB"):
            proxy = fetch_stock_chart_fallback("GOLDBEES.NS")
            if "ltp" in proxy:
                return {
                    "ltp": round(proxy["ltp"] * 100, 2),
                    "day_change_pct": proxy["day_change_pct"],
                    "source": "proxy:GOLDBEES.NSx100",
                }    

    return last_res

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
    stocks_out = {}
    for sym in stock_syms:
        res = fetch_stock(sym)
        print(f"STOCK {sym} -> {res}")
        stocks_out[sym] = res

    payload = {
        "stocks": stocks_out,
        "mfs": {code: fetch_mf(code) for code in mf_codes},
        "ipos": fetch_nse_ipos(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    db.collection("market_data").document("latest").set(payload, merge=True)
    print(f"Synced {len(stock_syms)} stocks, {len(mf_codes)} MFs, {len(payload['ipos'])} IPOs.")


if __name__ == "__main__":
    main()