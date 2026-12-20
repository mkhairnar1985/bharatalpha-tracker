import json
import urllib.parse
import urllib.request
import ssl
import certifi
SSL_CTX = ssl.create_default_context(cafile=certifi.where())
import math
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
import yfinance as yf
from fastapi import Query

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)

def clean_float(val):
    try:
        f = float(val)
        return round(f, 2) if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None

@app.get("/ltp")
def get_ltp(symbols: str = Query(...)):
    ticker_list = [s.strip().upper() for s in symbols.split(",") if s.strip()]
    results = {}

    for sym in ticker_list:
        try:
            closes = yf.Ticker(sym).history(period="3mo")["Close"].dropna()
            if closes.empty:
                results[sym] = {"error": "No price history returned"}
                continue

            ltp = clean_float(closes.iloc[-1])
            if ltp is None:
                results[sym] = {"error": "Invalid LTP (NaN/Inf)"}
                continue

            prev_close = clean_float(closes.iloc[-2]) if len(closes) > 1 else ltp
            day_change_pct = (
                round(((ltp - prev_close) / prev_close) * 100, 2)
                if prev_close not in (None, 0)
                else 0.0
            )
            sma20 = clean_float(closes.rolling(20).mean().iloc[-1]) if len(closes) >= 20 else ltp
            sma50 = clean_float(closes.rolling(50).mean().iloc[-1]) if len(closes) >= 50 else ltp

            results[sym] = {
                "ltp": ltp,
                "day_change_pct": day_change_pct,
                "sma20": sma20 if sma20 is not None else ltp,
                "sma50": sma50 if sma50 is not None else ltp,
            }
        except Exception as e:
            results[sym] = {"error": str(e)}

    return results

@app.get("/mf/search")
def search_mf(q: str = Query(..., min_length=2)):
    url = f"https://api.mfapi.in/mf/search?q={urllib.parse.quote(q)}"
    with urllib.request.urlopen(url, timeout=10,context=SSL_CTX) as resp:
        return json.loads(resp.read().decode("utf-8"))

@app.get("/mf/nav")
def get_mf_nav(codes: str = Query(..., description="Comma-separated AMFI scheme codes")):
    results = {}
    for code in [c.strip() for c in codes.split(",") if c.strip()]:
        try:
            url = f"https://api.mfapi.in/mf/{code}/latest"
            with urllib.request.urlopen(url, timeout=10,context=SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            latest = data.get("data", [{}])[0]
            results[code] = {
                "scheme_name": data.get("meta", {}).get("scheme_name", code),
                "nav": clean_float(latest.get("nav")),
                "date": latest.get("date"),
            }
        except Exception as e:
            results[code] = {"error": str(e)}
    return results
    """Fetch latest NAV and 1Y change for each scheme code."""
    results = {}
    for code in [c.strip() for c in codes.split(",") if c.strip()]:
        try:
            url = f"https://api.mfapi.in/mf/{code}/latest"
            with urllib.request.urlopen(url, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            latest = data.get("data", [{}])[0]
            results[code] = {
                "scheme_name": data.get("meta", {}).get("scheme_name", code),
                "nav": clean_float(latest.get("nav")),
                "date": latest.get("date"),
            }
        except Exception as e:
            results[code] = {"error": str(e)}
    return results