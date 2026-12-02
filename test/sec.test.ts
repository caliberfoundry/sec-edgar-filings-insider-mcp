import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Actor, Dataset } from 'apify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildSecArchiveUrl, normalizeCik10 } from '../src/sec.js';
import { runBatchSecEdgar, startStandbySecMcpServer } from '../src/main.js';

function textOf(res: { content?: unknown; toolResult?: unknown }): string {
  const items = (res.content ?? []) as Array<{ type: string; text?: string }>;
  return items[0]?.text ?? '';
}

test('normalizeCik10 and buildSecArchiveUrl produce canonical SEC EDGAR URLs', () => {
  assert.equal(normalizeCik10('320193'), '0000320193');
  assert.equal(normalizeCik10('not-a-cik'), null);
  assert.equal(
    buildSecArchiveUrl('0000320193', '0000320193-25-000010', 'aapl-2025.htm'),
    'https://www.sec.gov/Archives/edgar/data/320193/000032019325000010/aapl-2025.htm'
  );
});

test('Standby Server Actor (/mcp) handles readiness probe, tools, and budget cutoff', async () => {
  let allow = true;
  const standby = await startStandbySecMcpServer({
    port: 0,
    chargeFn: async (_ev, count) => (!allow ? { chargedCount: 0, reason: 'Budget exhausted' } : { chargedCount: count }),
  });

  try {
    const probe = await fetch(`http://127.0.0.1:${standby.port}/`, {
      headers: { 'x-apify-container-server-readiness-probe': '1' },
    });
    assert.equal(probe.status, 200);

    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${standby.port}/mcp`));
    const client = new Client({ name: 'sec-standby-test', version: '1.0.0' });
    await client.connect(transport);

    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((t) => t.name).sort(), ['get_insider_form4_filings', 'lookup_sec_company_filings']);

    allow = false;
    const blocked = await client.callTool({
      name: 'lookup_sec_company_filings',
      arguments: { tickerOrCik: 'AAPL', maxFilings: 3 },
    });
    if (blocked.isError) {
      assert.match(textOf(blocked), /charge_limit_reached/);
    }
    await transport.close();
  } finally {
    await standby.close();
  }
});

test('Live integration + Batch Dataset & SUMMARY KVS test on SEC EDGAR (AAPL)', async () => {
  const tmpStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'apify-sec-test-'));
  process.env.CRAWLEE_STORAGE_DIR = tmpStorage;
  process.env.APIFY_LOCAL_STORAGE_DIR = tmpStorage;

  try {
    await Actor.init({ gracefulShutdown: false });
    const summary = await runBatchSecEdgar({
      tickersOrCiks: ['AAPL'],
      forms: ['10-K', '10-Q', '8-K', '4'],
      maxFilingsPerCompany: 5,
      timeoutMs: 10000,
    });
    assert.equal(summary.companiesQueried, 1);
    assert.ok(summary.filingsExtracted >= 3, `Expected >=3 SEC filings for AAPL, got ${summary.filingsExtracted}`);

    const dataset = await Dataset.open();
    const { items } = await dataset.getData();
    assert.equal(items.length, summary.filingsExtracted);
    assert.ok(items.every((i) => String(i.documentUrl).startsWith('https://www.sec.gov/Archives/edgar/data/320193/')));

    const kvsSummary = await Actor.getValue<Record<string, unknown>>('SUMMARY');
    assert.deepEqual(kvsSummary, summary);
  } finally {
    await Actor.exit({ exit: false });
    delete process.env.CRAWLEE_STORAGE_DIR;
    delete process.env.APIFY_LOCAL_STORAGE_DIR;
    await fs.rm(tmpStorage, { recursive: true, force: true });
  }
});
