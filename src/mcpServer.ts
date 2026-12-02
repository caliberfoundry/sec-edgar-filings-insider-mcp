import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { fetchSecCompanyFilings } from './sec.js';

export interface McpServerOptions {
  onBillableFilings?: (count: number) => Promise<{ chargedCount: number; reason?: string }>;
}

/**
 * Builds an MCP server exposing read-only SEC EDGAR filings lookup and Form 4 insider tools.
 */
export function createSecEdgarMcpServer(options?: McpServerOptions): McpServer {
  const server = new McpServer({
    name: 'caliberfoundry-sec-edgar-filings-mcp',
    version: '1.0.0',
  });

  server.registerTool(
    'lookup_sec_company_filings',
    {
      title: 'Lookup SEC EDGAR Filings by Ticker or CIK',
      description:
        'Use when researching public US companies via SEC EDGAR. Resolves ticker symbols or 10-digit CIKs, returning filtered 10-K, 10-Q, 8-K, S-1, 13F, and Form 4 records with direct sec.gov/Archives document URLs.',
      inputSchema: {
        tickerOrCik: z.string().min(1).describe('US stock ticker (e.g. AAPL, NVDA) or numeric CIK.'),
        forms: z.array(z.string()).optional().describe('Optional form codes to include (e.g. ["10-K", "10-Q", "8-K"]).'),
        maxFilings: z.number().int().min(1).max(100).optional().default(15).describe('Max filings to return.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ tickerOrCik, forms, maxFilings }) => {
      const result = await fetchSecCompanyFilings({ tickerOrCik, forms, maxFilings });
      if (options?.onBillableFilings && result.filings.length > 0) {
        const res = await options.onBillableFilings(result.filings.length);
        if (res.chargedCount < 1) {
          return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'charge_limit_reached', reason: res.reason }) }] };
        }
        result.filings = result.filings.slice(0, res.chargedCount);
      }
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    'get_insider_form4_filings',
    {
      title: 'Extract SEC Form 4 & Form 144 Insider Filings',
      description:
        'Use when tracking executive or insider share transactions for a public US stock. Queries data.sec.gov specifically for Form 4 and Form 144 filings and computes 30-day insider filing counts.',
      inputSchema: {
        tickerOrCik: z.string().min(1).describe('US stock ticker (e.g. AAPL, MSFT) or numeric CIK.'),
        maxFilings: z.number().int().min(1).max(50).optional().default(15).describe('Max insider filings to return.'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ tickerOrCik, maxFilings }) => {
      const result = await fetchSecCompanyFilings({ tickerOrCik, forms: ['4', '144'], maxFilings });
      if (options?.onBillableFilings && result.filings.length > 0) {
        const res = await options.onBillableFilings(result.filings.length);
        if (res.chargedCount < 1) {
          return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'charge_limit_reached', reason: res.reason }) }] };
        }
        result.filings = result.filings.slice(0, res.chargedCount);
      }
      const cutoff30d = new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10);
      const filingsLast30d = result.filings.filter((f) => f.filingDate >= cutoff30d).length;
      return { content: [{ type: 'text', text: JSON.stringify({ ...result, filingsLast30d }, null, 2) }] };
    }
  );

  return server;
}
