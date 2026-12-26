import datetime
import json
import os
import urllib.parse
import xml.etree.ElementTree as ET
import urllib.request

import firebase_admin
from firebase_admin import credentials, firestore
import yfinance as yf

# Initialize Firebase Admin from GitHub Actions secret
if not firebase_admin._apps:
    sa_json = os.environ.get("FIREBASE_SERVICE_ACCOUNT")
    if sa_json:
        cred = credentials.Certificate(json.loads(sa_json))
        firebase_admin.initialize_app(cred)
    else:
        firebase_admin.initialize_app()

db = firestore.client()

# 1. Macro & Market Barometers
BAROMETERS = {
    "NIFTY50": "^NSEI",
    "SENSEX": "^BSESN",
    "INDIAVIX": "^INDIAVIX",
    "USDINR": "INR=X",
    "BRENT_CRUDE": "BZ=F",
    "GOLD_FUT": "GC=F",
    "US10Y": "^TNX",
}

def fetch_barometers():
    data = {}
    for label, symbol in BAROMETERS.items():
        try:
            ticker = yf.Ticker(symbol)
            hist = ticker.history(period="5d")
            if len(hist) >= 2:
                latest = float(hist["Close"].iloc[-1])
                prev = float(hist["Close"].iloc[-2])
                chg_pct = ((latest - prev) / prev) * 100
                data[label] = {
                    "symbol": symbol,
                    "price": round(latest, 2),
                    "changePct": round(chg_pct, 2),
                }
        except Exception as e:
            print(f"Error fetching {symbol}: {e}")
    return data

# 2. Free RSS Headline Fetcher
def parse_rss(url, source_name, limit=6):
    items = []
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0"}
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            root = ET.fromstring(resp.read())
        for item in root.findall(".//item")[:limit]:
            title = item.findtext("title", "").strip()
            link = item.findtext("link", "").strip()
            pub_date = item.findtext("pubDate", "").strip()
            if title and link:
                items.append({
                    "title": title,
                    "link": link,
                    "published": pub_date,
                    "source": source_name,
                })
    except Exception as e:
        print(f"RSS error ({source_name}): {e}")
    return items

def fetch_all_news():
    news = []
    # General India Markets RSS
    news.extend(parse_rss(
        "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms",
        "ET Markets",
        limit=6
    ))
    # RBI / India Macro / Fed via Google News RSS
    macro_q = urllib.parse.quote("RBI OR Fed interest rate OR India CPI OR Nifty market")
    news.extend(parse_rss(
        f"https://news.google.com/rss/search?q={macro_q}&hl=en-IN&gl=IN&ceid=IN:en",
        "Macro & Policy",
        limit=6
    ))
    # Your Watchlist / Holdings
    stocks_q = urllib.parse.quote("HDFCBANK OR BANKBARODA OR DMART NSE")
    news.extend(parse_rss(
        f"https://news.google.com/rss/search?q={stocks_q}&hl=en-IN&gl=IN&ceid=IN:en",
        "Holdings News",
        limit=6
    ))
    return news

def main():
    payload = {
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "barometers": fetch_barometers(),
        "news": fetch_all_news(),
    }
    db.collection("market_pulse").document("latest").set(payload)
    print("Updated market_pulse/latest successfully.")

if __name__ == "__main__":
    main()