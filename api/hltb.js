// Backlog Wallet — proxy do HowLongToBeat
// Runtime: Node (NIE edge — edge ma ten sam problem co Cloudflare Workers)
//
// Jak to działa:
//   1. GET /api/bleed/init  -> token
//   2. token to base64: "timestamp::IP|UserAgent|hpKey|hpVal|hash"
//   3. wyciągamy hpKey i hpVal z tokena
//   4. POST /api/bleed z nagłówkami x-auth-token, x-hp-key, x-hp-val
//      oraz tą samą parą powtórzoną w body jako { [hpKey]: hpVal }
//
// User-Agent musi być identyczny w kroku 1 i 4.

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

const BROWSER_HEADERS = {
  accept: "*/*",
  "accept-language": "en-US,en;q=0.9",
  priority: "u=1, i",
  referer: "https://howlongtobeat.com/",
  "sec-ch-ua": '"Chromium";v="147", "Not.A/Brand";v="8"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"macOS"',
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
  "user-agent": UA
};

function searchBody(query, hpKey, hpVal) {
  const payload = {
    searchType: "games",
    searchTerms: query.split(" ").filter(Boolean),
    searchPage: 1,
    size: 20,
    searchOptions: {
      games: {
        userId: 0,
        platform: "",
        sortCategory: "popular",
        rangeCategory: "main",
        rangeTime: { min: null, max: null },
        gameplay: { perspective: "", flow: "", genre: "", difficulty: "" },
        rangeYear: { min: "", max: "" },
        modifier: ""
      },
      users: { sortCategory: "postcount" },
      lists: { sortCategory: "follows" },
      filter: "",
      sort: 0,
      randomizer: 0
    },
    useCache: true
  };
  payload[hpKey] = hpVal;
  return JSON.stringify(payload);
}

// najlepiej dopasowany wynik, nie po prostu pierwszy
function bestMatch(results, query) {
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const q = norm(query);
  let best = results[0];
  let bestScore = -1;
  for (const g of results) {
    const name = norm(g.game_name || g.profile_name);
    let score = 0;
    if (name === q) score = 100;
    else if (name.startsWith(q)) score = 60;
    else if (name.includes(q)) score = 30;
    score -= Math.abs(name.length - q.length) * 0.1;
    if (score > bestScore) { bestScore = score; best = g; }
  }
  return best;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "public, max-age=86400");

  if (req.method === "OPTIONS") return res.status(204).end();

  const query = (req.query.q || "").trim();
  if (!query) return res.status(400).json({ error: "brak parametru q" });

  try {
    // krok 1 — token sesji
    const initRes = await fetch("https://howlongtobeat.com/api/bleed/init", {
      headers: BROWSER_HEADERS
    });

    if (!initRes.ok) {
      return res.status(502).json({
        error: "init nie zadziałał",
        status: initRes.status
      });
    }

    const { token } = await initRes.json();

    // krok 2 — rozbieramy token na części
    const parts = Buffer.from(token, "base64").toString("utf8").split("|");
    const hpKey = parts[2];
    const hpVal = parts[3];

    if (!hpKey || !hpVal) {
      return res.status(502).json({
        error: "nie udało się odczytać klucza z tokena",
        parts: parts.length
      });
    }

    // krok 3 — wyszukiwanie
    const searchRes = await fetch("https://howlongtobeat.com/api/bleed", {
      method: "POST",
      headers: {
        ...BROWSER_HEADERS,
        "content-type": "application/json",
        origin: "https://howlongtobeat.com",
        "x-auth-token": token,
        "x-hp-key": hpKey,
        "x-hp-val": hpVal
      },
      body: searchBody(query, hpKey, hpVal)
    });

    const text = await searchRes.text();

    if (!searchRes.ok) {
      return res.status(502).json({
        error: "wyszukiwanie odrzucone",
        status: searchRes.status,
        peek: text.slice(0, 200)
      });
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return res.status(502).json({
        error: "odpowiedź nie jest JSON-em",
        peek: text.slice(0, 200)
      });
    }

    const results = (data && data.data) || [];
    if (!results.length) {
      return res.status(404).json({ error: "nie znaleziono", query });
    }

    const g = bestMatch(results, query);

    return res.status(200).json({
      name: g.game_name || g.profile_name || "",
      main: Math.round(((g.comp_main || 0) / 3600) * 10) / 10,
      extra: Math.round(((g.comp_plus || 0) / 3600) * 10) / 10,
      complete: Math.round(((g.comp_100 || 0) / 3600) * 10) / 10
    });
  } catch (e) {
    return res.status(500).json({ error: "błąd serwera", detail: String(e) });
  }
}
