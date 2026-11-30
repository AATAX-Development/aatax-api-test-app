// The test app's server: keeps the AATAX API key (data/config.json, never sent to
// the browser), serves the page, and passes the page's calls to AATAX's practice
// API with the key, an Idempotency-Key and X-Acting-User. Listens on this
// computer only. No dependencies.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const CONFIG = join(ROOT, 'data', 'config.json');
const PORT = Number(process.env.PORT) || 4400;
const DEFAULTS = { apiKey: '', baseUrl: 'https://api.dev.aatax.ai/api/v1/ext', actingUser: 'test-app-user' };

function config() {
    if (!existsSync(CONFIG)) return { ...DEFAULTS };
    return { ...DEFAULTS, ...JSON.parse(readFileSync(CONFIG, 'utf8')) };
}
function saveConfig(c) {
    mkdirSync(join(ROOT, 'data'), { recursive: true });
    writeFileSync(CONFIG, JSON.stringify(c, null, 2));
}
/** What the page may see of the settings: never the key itself. */
const publicSettings = (c) => ({
    baseUrl: c.baseUrl,
    actingUser: c.actingUser,
    hasKey: !!c.apiKey,
    keyStart: c.apiKey ? `${c.apiKey.slice(0, 14)}…` : null,
});

// The last calls made to AATAX, for the page's log
const calls = [];
const remember = (c) => {
    calls.unshift(c);
    calls.length = Math.min(calls.length, 100);
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };

async function body(req) {
    const parts = [];
    for await (const p of req) parts.push(p);
    return Buffer.concat(parts).toString('utf8');
}
function send(res, status, data, type = 'application/json') {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(type === 'application/json' ? JSON.stringify(data) : data);
}

/** Passes a call to AATAX's practice API, as the practice, with its key. */
async function toAatax(req, res, path) {
    const c = config();
    if (!c.apiKey) return send(res, 400, { error: { code: 'no_key', message: 'Add your AATAX API key in Settings first.' } });
    if (!path.startsWith('/') || path.includes('..')) return send(res, 400, { error: { code: 'bad_path', message: 'Not an API path.' } });
    const url = `${c.baseUrl.replace(/\/$/, '')}${path}`;
    const method = req.method;
    const raw = method === 'GET' || method === 'HEAD' ? undefined : await body(req);
    const headers = {
        Authorization: `Bearer ${c.apiKey}`,
        Accept: 'application/json',
        'X-Acting-User': c.actingUser || 'test-app-user',
    };
    if (raw) headers['Content-Type'] = 'application/json';
    // A change is sent with an Idempotency-Key: a retry with the same key isn't done twice
    if (method !== 'GET') headers['Idempotency-Key'] = req.headers['x-idempotency-key'] || randomUUID();
    const started = Date.now();
    try {
        const r = await fetch(url, { method, headers, body: raw || undefined });
        const text = await r.text();
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            data = { raw: text.slice(0, 2000) };
        }
        remember({
            at: new Date().toISOString(),
            method,
            path,
            status: r.status,
            ms: Date.now() - started,
            requestId: r.headers.get('x-request-id'),
            code: data?.error?.code ?? null,
        });
        send(res, r.status, data);
    } catch (e) {
        remember({ at: new Date().toISOString(), method, path, status: 0, ms: Date.now() - started, code: 'unreachable' });
        send(res, 502, { error: { code: 'unreachable', message: `AATAX couldn’t be reached: ${e.message}` } });
    }
}

const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    try {
        if (u.pathname.startsWith('/aatax/')) return await toAatax(req, res, u.pathname.slice('/aatax'.length) + u.search);
        if (u.pathname === '/local/settings' && req.method === 'GET') return send(res, 200, publicSettings(config()));
        if (u.pathname === '/local/settings' && req.method === 'PUT') {
            const input = JSON.parse((await body(req)) || '{}');
            const c = config();
            if (typeof input.apiKey === 'string' && input.apiKey.trim()) c.apiKey = input.apiKey.trim();
            if (typeof input.baseUrl === 'string' && /^https:\/\/|^http:\/\/localhost/.test(input.baseUrl)) c.baseUrl = input.baseUrl.trim();
            if (typeof input.actingUser === 'string') c.actingUser = input.actingUser.trim().slice(0, 100);
            saveConfig(c);
            return send(res, 200, publicSettings(c));
        }
        if (u.pathname === '/local/log') return send(res, 200, calls);
        if (req.method !== 'GET') return send(res, 405, { error: { code: 'method', message: 'Not here.' } });
        const file = normalize(join(PUBLIC, u.pathname === '/' ? 'index.html' : u.pathname));
        if (!file.startsWith(PUBLIC) || !existsSync(file)) return send(res, 404, 'Not found', 'text/plain');
        return send(res, 200, readFileSync(file), TYPES[extname(file)] ?? 'application/octet-stream');
    } catch (e) {
        send(res, 500, { error: { code: 'local_error', message: e.message } });
    }
});

server.listen(PORT, '127.0.0.1', () => {
    const c = config();
    console.log(`The AATAX API test app is on http://localhost:${PORT}`);
    console.log(c.apiKey ? `Using AATAX at ${c.baseUrl} with key ${c.apiKey.slice(0, 14)}…` : 'No API key yet: add it in Settings.');
});
