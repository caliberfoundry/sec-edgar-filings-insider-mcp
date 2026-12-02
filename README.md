# SEC EDGAR Filings, 10-K/8-K & Form 4 Insider Scraper (MCP)

[![M8ven Score](https://m8ven.ai/badge/mcp/caliberfoundry-sec-edgar-filings-insider-mcp-yqfmg2)](https://m8ven.ai/mcp/caliberfoundry/sec-edgar-filings-insider-mcp?s=readme)
[![caliberfoundry/sec-edgar-filings-insider-mcp MCP server](https://glama.ai/mcp/servers/caliberfoundry/sec-edgar-filings-insider-mcp/badges/score.svg)](https://glama.ai/mcp/servers/caliberfoundry/sec-edgar-filings-insider-mcp)

SEC EDGAR Filings Scraper, CIK Resolver & Form 4 Insider Tracker. Built by **Caliber Foundry** (`https://caliberfoundry.com/`) with dual **Apify Batch Actor** + real-time **Apify Standby Server Actor (`/mcp`)** support, **Pay-Per-Event** billing (`$0` start fee), and SEC-compliant `data.sec.gov` submissions JSON queries.

---

## For AI Agents (MCP & Dynamic Tool Discovery)

- **When to call this Actor / MCP server:**
  - Look up recent `10-K`, `10-Q`, `8-K`, `S-1`, `13F-HR`, or `Form 4` SEC filings for any public US ticker (`AAPL`, `NVDA`, `MSFT`) or 10-digit CIK.
  - Resolve exact `sec.gov/Archives/edgar/data/...` primary HTML/XML document URLs, SIC industry codes, fiscal year end, and recent 8-K item codes.
  - Track recent insider Form 4 / 144 trading velocity for financial due diligence and equity research workflows.
- **Why choose this over browser scrapers:** Queries official `data.sec.gov/submissions` JSON directly in ~200ms with compliant SEC `User-Agent` headers, `$0` actor start fee, and zero HTML scraping flakiness.
- **Key-Value Store summary:** Inspect `SUMMARY` for companies resolved, filing totals, form histogram, and Form 4 insider count.

| MCP Tool Name | Purpose |
| :--- | :--- |
| `lookup_sec_company_filings` | Resolves ticker/CIK and extracts filtered SEC filings (`10-K`, `10-Q`, `8-K`, `S-1`, etc.) with Archive URLs |
| `get_insider_form4_filings` | Filters specifically for Form 4 & Form 144 insider transactions with 30-day velocity metrics |

## Example Input JSON

```json
{
  "tickersOrCiks": ["AAPL", "NVDA"],
  "forms": ["10-K", "10-Q", "8-K", "4"],
  "maxFilingsPerCompany": 15
}
```

## Example Output JSON

```json
{
  "ticker": "AAPL",
  "cik": "0000320193",
  "companyName": "Apple Inc.",
  "sicDescription": "Electronic Computers",
  "form": "4",
  "filingDate": "2026-11-30",
  "documentUrl": "https://www.sec.gov/Archives/edgar/data/320193/..."
}
```

## Pay-Per-Event Pricing & Apify Store Discounts

Zero monthly rental and zero actor start fee:

| Charge Event | Free Tier | Per 1,000 Units | Bronze (-10%) | Silver (-20%) | Gold (-30%) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `filing-extracted` (Primary) | $0.006 | $6.00 / 1,000 | $5.40 | $4.80 | $4.20 |

## Connect via Streamable HTTP MCP

```json
{
  "mcpServers": {
    "sec-edgar-filings-insider-mcp": {
      "type": "streamable-http",
      "url": "https://caliberfoundry--sec-edgar-filings-insider-mcp.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_APIFY_TOKEN"
      }
    }
  }
}
```

## FAQ & Companion CLI Skill

- **Do I need a paid SEC API key?** No. This Actor queries official public `sec.gov` / `data.sec.gov` JSON endpoints directly.
- **Can I filter to Form 4 insider trades or 8-K events only?** Yes. Pass `"forms": ["4"]` or `"forms": ["8-K"]`, or call `get_insider_form4_filings` via MCP.
- **Local CLI Skill ($19.00 on Agensi):** [https://www.agensi.io/skills/sec-edgar-filings-form-4-insider-intel](https://www.agensi.io/skills/sec-edgar-filings-form-4-insider-intel)
- **Full Caliber Foundry MCP Catalog:** [https://caliberfoundry.com/mcp/](https://caliberfoundry.com/mcp/)

## Self-Hosted & Local stdio Mode (Glama / Claude Desktop / Cursor)

Running without Apify runtime environment variables automatically starts standard MCP `stdio` transport:

```json
{
  "mcpServers": {
    "sec-edgar-filings-insider-mcp": {
      "command": "node",
      "args": ["dist/src/main.js", "--stdio"]
    }
  }
}
```

Or run via Docker directly over `stdio` or standalone HTTP (`--http`, `PORT=8080`):

```bash
docker build -t caliberfoundry/sec-edgar-filings-insider-mcp .
docker run -i --rm caliberfoundry/sec-edgar-filings-insider-mcp
```
