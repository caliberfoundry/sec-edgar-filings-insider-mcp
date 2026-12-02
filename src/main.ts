import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { Actor, log } from 'apify';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { fetchSecCompanyFilings } from './sec.js';
import { createSecEdgarMcpServer } from './mcpServer.js';

const ActorInputSchema = z.object({
  tickersOrCiks: z.array(z.string().min(1)).min(1).max(50).default(['AAPL']),
  forms: z.array(z.string()).optional().default([]),
  maxFilingsPerCompany: z.number().int().min(1).max(100).optional().default(15),
  timeoutMs: z.number().int().min(1000).max(30000).optional().default(10000),
});

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 1024 * 1024) throw new Error('Request payload exceeds 1MB limit');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : undefined;
}

/**
 * Starts the Apify Standby Server Actor HTTP listener at /mcp with multi-tenant PPE billing.
 */
export async function startStandbySecMcpServer(options?: {
  port?: number;
  chargeFn?: (eventName: 'filing-extracted', count: number, requestId?: string) => Promise<{ chargedCount: number; reason?: string }>;
}): Promise<{ httpServer: http.Server; port: number; close: () => Promise<void> }> {
  const envPort = Number(process.env.PORT || process.env.ACTOR_WEB_SERVER_PORT || 0) || undefined;
  const targetPort = options?.port ?? envPort ?? (Actor.config.get('standbyPort') || 8080);
  const chargeFn =
    options?.chargeFn ??
    (async (eventName: 'filing-extracted', count: number, requestId?: string) => {
      const pricingInfo = Actor.getChargingManager().getPricingInfo();
      if (!pricingInfo.isPayPerEvent) return { chargedCount: count };
      const res = await Actor.charge({
        eventName,
        count,
        requestId,
        idempotencyKey: requestId ? `req-${requestId}-${crypto.randomUUID()}` : crypto.randomUUID(),
      });
      return {
        chargedCount: res.chargedCount,
        reason: res.chargedCount < 1 ? 'Pay-per-event budget limit reached.' : undefined,
      };
    });

  const httpServer = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers['x-apify-container-server-readiness-probe']) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Readiness probe OK\n');
      return;
    }
    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    if (reqUrl.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', mode: 'standby-mcp' }));
      return;
    }
    if (reqUrl.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found', expectedMcpPath: '/mcp' }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'method_not_allowed', message: 'Standby /mcp expects POST JSON-RPC.' }));
      return;
    }

    const reqIdHdr = req.headers['x-actor-request-id'] ?? req.headers['x-apify-request-id'];
    const apifyRequestId = Array.isArray(reqIdHdr) ? reqIdHdr[0] : reqIdHdr;

    try {
      const parsedBody = await readJsonBody(req);
      const server = createSecEdgarMcpServer({
        onBillableFilings: (count) => chargeFn('filing-extracted', count, apifyRequestId),
      });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      log.error('Standby SEC EDGAR MCP request failed', { error: err instanceof Error ? err.message : String(err) });
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad_request', message: err instanceof Error ? err.message : String(err) }));
      }
    }
  });

  await new Promise<void>((resolve) => httpServer.listen(targetPort, '0.0.0.0', resolve));
  const address = httpServer.address();
  const actualPort = typeof address === 'object' && address ? address.port : targetPort;

  return {
    httpServer,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/**
 * Executes batch SEC EDGAR filings extraction, writes Dataset items, charges PPE, and stores SUMMARY in KVS.
 */
export async function runBatchSecEdgar(rawInput: unknown): Promise<{
  companiesQueried: number;
  filingsExtracted: number;
  formHistogram: Record<string, number>;
  errors: Array<{ query: string; error: string }>;
}> {
  const input = ActorInputSchema.parse(rawInput ?? {});
  const pricingInfo = Actor.getChargingManager().getPricingInfo();
  const formHistogram: Record<string, number> = {};
  const errors: Array<{ query: string; error: string }> = [];
  let filingsExtracted = 0;

  for (const query of input.tickersOrCiks) {
    const result = await fetchSecCompanyFilings({
      tickerOrCik: query,
      forms: input.forms,
      maxFilings: input.maxFilingsPerCompany,
      timeoutMs: input.timeoutMs,
    });
    if (result.error) {
      errors.push({ query, error: result.error });
      continue;
    }

    let items = result.filings;
    if (pricingInfo.isPayPerEvent && items.length > 0) {
      const charge = await Actor.charge({
        eventName: 'filing-extracted',
        count: items.length,
        idempotencyKey: crypto.randomUUID(),
      });
      items = items.slice(0, charge.chargedCount);
    }
    if (items.length > 0) {
      await Actor.pushData(items);
      filingsExtracted += items.length;
      for (const f of items) {
        formHistogram[f.form] = (formHistogram[f.form] ?? 0) + 1;
      }
    }
  }

  const summary = {
    companiesQueried: input.tickersOrCiks.length,
    filingsExtracted,
    formHistogram,
    errors,
  };
  await Actor.setValue('SUMMARY', summary);
  return summary;
}

/**
 * Starts the local stdio MCP transport (default for Glama, Claude Desktop, Cursor, and self-hosted CLI).
 */
export async function startStdioMcpServer(options?: { allowPrivateHosts?: boolean }): Promise<void> {
  const server = createSecEdgarMcpServer();
  const transport = new StdioServerTransport();
  const shutdown = async () => {
    try { await transport.close(); } catch {}
    try { await server.close(); } catch {}
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  await server.connect(transport);
}

async function main(): Promise<void> {
  const isExplicitStdio = process.argv.includes('--stdio') || process.env.MCP_TRANSPORT === 'stdio';
  const isExplicitHttp =
    process.argv.includes('--http') ||
    process.env.APIFY_META_ORIGIN === 'STANDBY' ||
    process.env.MCP_STANDBY_MODE === 'true' ||
    process.env.MCP_TRANSPORT === 'http';
  const isApifyBatch =
    process.argv.includes('--batch') ||
    process.env.APIFY_IS_AT_HOME === '1' ||
    Boolean(process.env.APIFY_ACTOR_RUN_ID);

  const useStdio = isExplicitStdio || (!isExplicitHttp && !isApifyBatch);
  if (useStdio) {
    await startStdioMcpServer();
    return;
  }

  const inApifyCloud = process.env.APIFY_IS_AT_HOME === '1' || process.env.APIFY_META_ORIGIN === 'STANDBY';
  if (inApifyCloud || isApifyBatch) {
    await Actor.init();
  }

  if (isExplicitHttp) {
    const standby = await startStandbySecMcpServer();
    log.info('Standby Streamable HTTP MCP server listening', { port: standby.port, path: '/mcp' });
    const shutdown = async () => {
      await standby.close();
      if (inApifyCloud) await Actor.exit();
    };
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
    return;
  }

  try {
    const rawInput = await Actor.getInput();
    const summary = await runBatchSecEdgar(rawInput ?? {});
    log.info('Batch run finished', summary);
  } finally {
    await Actor.exit();
  }
}

const isEntrypoint = Boolean(
  process.argv[1] && (process.argv[1].endsWith('main.js') || process.argv[1].endsWith('main.ts'))
);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
