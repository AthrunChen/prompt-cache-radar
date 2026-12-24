import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { URL } from 'node:url';
import {
  CacheRadarSession,
  extractUsageFromJson,
  extractUsageFromSse,
  fingerprintRequest
} from './analyzer.mjs';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length'
]);

/**
 * Create a local transparent HTTP reverse proxy that forwards requests to an
 * OpenAI/Anthropic-compatible upstream while extracting redacted prompt-cache metrics.
 * Credentials (Authorization / x-api-key) are forwarded to the upstream in memory
 * and NEVER logged, stored, or returned by /_radar/* endpoints.
 */
export function createRadarProxyServer(options = {}) {
  const upstreamBase = String(options.upstream || 'https://api.ainestracloud.com').replace(/\/+$/, '');
  const upstreamUrl = new URL(upstreamBase);
  const session = options.session || new CacheRadarSession({ customRates: options.customRates });
  const logFile = options.logFile || null;
  const onTurn = typeof options.onTurn === 'function' ? options.onTurn : null;

  const server = http.createServer((clientReq, clientRes) => {
    const reqUrl = new URL(clientReq.url || '/', 'http://127.0.0.1');

    if (reqUrl.pathname === '/_radar/health') {
      const body = JSON.stringify({ ok: true, upstreamHost: upstreamUrl.host, turns: session.events.length });
      clientRes.writeHead(200, { 'content-type': 'application/json' });
      clientRes.end(body);
      return;
    }

    if (reqUrl.pathname === '/_radar/stats') {
      const body = JSON.stringify({
        summary: session.getSummary(),
        recentTurns: session.events.slice(-20)
      });
      clientRes.writeHead(200, { 'content-type': 'application/json' });
      clientRes.end(body);
      return;
    }

    if (reqUrl.pathname === '/_radar/report') {
      clientRes.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
      clientRes.end(session.formatMarkdownReport());
      return;
    }

    const startedAt = Date.now();
    const reqChunks = [];
    clientReq.on('data', (chunk) => reqChunks.push(chunk));
    clientReq.on('end', () => {
      const rawReqBuffer = Buffer.concat(reqChunks);
      let parsedReq = null;
      if (rawReqBuffer.length > 0 && rawReqBuffer.length <= 8 * 1024 * 1024) {
        try {
          parsedReq = JSON.parse(rawReqBuffer.toString('utf8'));
        } catch {
          parsedReq = null;
        }
      }

      const targetPath =
        (upstreamUrl.pathname === '/' ? '' : upstreamUrl.pathname.replace(/\/+$/, '')) +
        (clientReq.url || '/');

      const forwardHeaders = {};
      for (const [k, v] of Object.entries(clientReq.headers)) {
        const lower = k.toLowerCase();
        if (HOP_BY_HOP_HEADERS.has(lower)) continue;
        // Request uncompressed upstream response so we can inspect SSE/JSON usage cleanly
        if (lower === 'accept-encoding') continue;
        forwardHeaders[k] = v;
      }
      forwardHeaders.host = upstreamUrl.host;
      if (rawReqBuffer.length > 0) {
        forwardHeaders['content-length'] = String(rawReqBuffer.length);
      }

      const transport = upstreamUrl.protocol === 'https:' ? https : http;
      const upstreamReq = transport.request(
        {
          protocol: upstreamUrl.protocol,
          hostname: upstreamUrl.hostname,
          port: upstreamUrl.port || (upstreamUrl.protocol === 'https:' ? 443 : 80),
          method: clientReq.method,
          path: targetPath,
          headers: forwardHeaders
        },
        (upstreamRes) => {
          const resHeaders = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (HOP_BY_HOP_HEADERS.has(k.toLowerCase())) continue;
            resHeaders[k] = v;
          }
          const contentType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
          const isSse = contentType.includes('text/event-stream');

          clientRes.writeHead(upstreamRes.statusCode || 502, resHeaders);

          const captureChunks = [];
          let capturedBytes = 0;
          const maxCaptureBytes = 4 * 1024 * 1024;

          upstreamRes.on('data', (chunk) => {
            clientRes.write(chunk);
            if (capturedBytes + chunk.length <= maxCaptureBytes) {
              captureChunks.push(chunk);
              capturedBytes += chunk.length;
            }
          });

          upstreamRes.on('end', () => {
            clientRes.end();

            const shouldInspect =
              clientReq.method === 'POST' &&
              (reqUrl.pathname.includes('/messages') ||
                reqUrl.pathname.includes('/chat/completions') ||
                reqUrl.pathname.includes('/responses'));

            if (!shouldInspect) return;

            const fp = fingerprintRequest(reqUrl.pathname, parsedReq);
            const rawResText = Buffer.concat(captureChunks).toString('utf8');
            let usage = null;
            if (isSse) {
              usage = extractUsageFromSse(fp.protocol, rawResText);
            } else {
              try {
                usage = extractUsageFromJson(fp.protocol, JSON.parse(rawResText));
              } catch {
                usage = null;
              }
            }

            const record = session.recordTurn({
              pathname: reqUrl.pathname,
              statusCode: upstreamRes.statusCode || 0,
              latencyMs: Date.now() - startedAt,
              fingerprint: fp,
              usage
            });

            if (logFile) {
              try {
                fs.appendFileSync(logFile, JSON.stringify(record) + '\n', 'utf8');
              } catch {
                // Never crash request forwarding on local log write failure
              }
            }
            if (onTurn) onTurn(record);
          });
        }
      );

      upstreamReq.on('error', (err) => {
        if (!clientRes.headersSent) {
          clientRes.writeHead(502, { 'content-type': 'application/json' });
          clientRes.end(JSON.stringify({ error: { message: `Upstream error: ${err.message}`, type: 'proxy_error' } }));
        } else {
          clientRes.end();
        }
      });

      if (rawReqBuffer.length > 0) {
        upstreamReq.write(rawReqBuffer);
      }
      upstreamReq.end();
    });
  });

  return { server, session };
}
