/**
 * Runs the real NSE read the way the live server starts the scraper (`node <tsx cli.mjs> <entry>`), with
 * only the network faked: NSE's data service (fetch) and NSE's page (the browser resolves
 * www.nseindia.com to a local HTTPS server). argv[2] = JSON {api: 500 | 'empty', html}.
 */
import https from 'node:https';
import fs from 'node:fs';
import puppeteer from 'puppeteer';

const scenario = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) as {
  api: number | 'empty';
  html: string;
  key: string;
  cert: string;
};

const server = https.createServer(
  { key: fs.readFileSync(scenario.key), cert: fs.readFileSync(scenario.cert) },
  (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(scenario.html);
  }
);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
const port = (server.address() as { port: number }).port;

const launch = puppeteer.launch.bind(puppeteer);
puppeteer.launch = ((options: { args?: string[] }) =>
  launch({
    ...options,
    args: [
      ...(options.args ?? []),
      `--host-resolver-rules=MAP www.nseindia.com 127.0.0.1:${port}`,
      '--ignore-certificate-errors',
      '--no-proxy-server',
    ],
  })) as typeof puppeteer.launch;

globalThis.fetch = (async () =>
  scenario.api === 'empty'
    ? new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
    : new Response('down', { status: scenario.api })) as typeof fetch;

const { scrapeNSEIPOs } = await import('../../../src/scrapers/nse-scraper.js');
const result = await scrapeNSEIPOs();
server.close();
process.stdout.write(`\nRESULT=${JSON.stringify(result)}\n`);
process.exit(0);
