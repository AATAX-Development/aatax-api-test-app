// The test app's page: everything goes through our own server (/aatax/...), which
// adds the AATAX API key. No framework: a little state and a few render functions.

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (n) =>
    n === null || n === undefined ? '—' : `£${Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
/** The UK tax year a date falls in (6 April to 5 April), like 2026-27. */
const taxYearOf = (d) => {
    const y = d.getFullYear() - (d.getMonth() < 3 || (d.getMonth() === 3 && d.getDate() < 6) ? 1 : 0);
    return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
};
const CURRENT_YEAR = taxYearOf(new Date());
const LAST_YEAR = taxYearOf(new Date(Date.now() - 365 * 86_400_000));
/** Last year (ended: year end) and this year (quarterly updates). */
const TAX_YEARS = [LAST_YEAR, CURRENT_YEAR];
const today = () => new Date().toISOString().slice(0, 10);
const TYPE_NAME = { 'self-employment': 'Self-employment', 'uk-property': 'UK property', 'foreign-property': 'Overseas property' };

const state = {
    me: null,
    clients: [],
    client: null,
    tab: 'records',
    categories: {},
    records: [],
    nextCursor: null,
    editing: null,
    quarterly: { businessId: null, taxYear: CURRENT_YEAR, periodEnd: null, year: null, preview: null, result: null },
    yearEnd: { taxYear: LAST_YEAR, checklist: null, calculationId: null, calculation: null, approved: false, amend: false, result: null },
};

// ---------- Talking to AATAX (through our server) ----------

async function api(method, path, body) {
    const r = await fetch(`/aatax${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const data = r.status === 204 ? null : await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, data, error: data?.error ?? null };
}

function say(text, ok = false) {
    const b = $('#banner');
    b.className = `banner${ok ? ' ok' : ''}`;
    b.innerHTML = `<span>${text}</span><button class="ghost small" type="button">Dismiss</button>`;
    b.hidden = false;
    $('button', b).onclick = () => (b.hidden = true);
}
/** An AATAX error, with its code (what software programs against) and message. */
const failed = (r, what) =>
    say(`${esc(what)}: <code>${esc(r.error?.code ?? r.status)}</code> ${esc(r.error?.message ?? '')}${r.error?.details ? ` <code>${esc(JSON.stringify(r.error.details).slice(0, 300))}</code>` : ''}`);

async function categoriesFor(type) {
    if (!state.categories[type]) {
        const r = await api('GET', `/categories?businessType=${encodeURIComponent(type)}`);
        state.categories[type] = r.ok ? r.data : { categories: [], excluded: [] };
    }
    return state.categories[type];
}

// ---------- Who we are, and the clients ----------

async function loadMe() {
    const r = await api('GET', '/me');
    if (!r.ok) {
        $('#whoami').innerHTML = `<span class="pill bad">Not connected</span> ${esc(r.error?.message ?? '')}`;
        return;
    }
    state.me = r.data;
    $('#whoami').innerHTML = `Acting for <b>${esc(r.data.practice.name)}</b> with key <b>${esc(r.data.key.name)}</b>
        <span class="pill ${r.data.key.mode === 'live' ? 'warn' : 'good'}">${esc(r.data.key.mode)}</span>`;
}

async function loadClients() {
    const r = await api('GET', '/clients');
    if (!r.ok) return failed(r, 'Clients couldn’t be loaded');
    state.clients = r.data.items;
    renderClients();
}

function renderClients() {
    const showArchived = $('#show-archived').checked;
    $('#clients').innerHTML = state.clients
        .filter((c) => showArchived || !c.archived || c.id === state.client?.id)
        .map(
            (c) => `<li><button type="button" data-client="${c.id}" aria-current="${state.client?.id === c.id}" class="${c.archived ? 'archived' : ''}">
                <span class="who">${esc(c.firstName)} ${esc(c.lastName)}</span>
                <span class="meta">${esc(c.nino ?? '')} · ${esc(c.authorisation)}${c.archived ? ' · archived' : ''}</span>
            </button></li>`,
        )
        .join('') || '<li class="muted">No clients yet.</li>';
}

// ---------- Adding, editing and archiving clients ----------

/** HMRC's answer to the authorisation request, in words. */
const askedHmrc = (req) =>
    !req
        ? ''
        : req.sent
          ? `HMRC has asked them to authorise the practice (invitation ${esc(req.invitationId ?? '')}). They accept it with HMRC.`
          : `HMRC didn’t take the authorisation request: ${esc(req.error?.message ?? '')} Fix it with the client, then “Ask HMRC again”.`;

async function addClient(form) {
    const f = Object.fromEntries(new FormData(form));
    if (!f.utr) delete f.utr;
    const r = await api('POST', '/clients', f);
    if (r.error?.code === 'client_exists') {
        $('#add-client').close();
        say(`They’re already in the practice. <button class="ghost small" type="button" data-client="${esc(r.error.details?.clientId ?? '')}">Open them</button>`);
        return;
    }
    if (!r.ok) return failed(r, 'The client wasn’t added');
    $('#add-client').close();
    form.reset();
    await loadClients();
    await openClient(r.data.id);
    say(`${esc(r.data.firstName)} ${esc(r.data.lastName)} added. ${askedHmrc(r.data.authorisationRequest)}`, !!r.data.authorisationRequest?.sent);
}

function openEdit() {
    const c = state.client;
    const f = $('#edit-client-form');
    f.firstName.value = c.firstName ?? '';
    f.lastName.value = c.lastName ?? '';
    f.email.value = c.email ?? '';
    f.phone.value = c.phone ?? '';
    $('#edit-client').showModal();
}

async function editClient(form) {
    const c = state.client;
    const f = Object.fromEntries(new FormData(form));
    // Only what changed goes to AATAX
    const body = {};
    for (const k of ['firstName', 'lastName', 'email']) if (f[k] !== (c[k] ?? '')) body[k] = f[k];
    if (f.phone !== (c.phone ?? '')) body.phone = f.phone || null;
    if (!Object.keys(body).length) return $('#edit-client').close();
    const r = await api('PATCH', `/clients/${c.id}`, body);
    if (!r.ok) return failed(r, 'The client wasn’t changed');
    $('#edit-client').close();
    say(`Changed in AATAX: ${esc(r.data.changed.join(', ') || 'nothing')}.`, true);
    await loadClients();
    await openClient(c.id);
}

async function archiveClient() {
    const c = state.client;
    if (!confirm(`Archive ${c.firstName} ${c.lastName}? Nothing is deleted; they leave the practice’s lists and AATAX stops checking them with HMRC.`)) return;
    const r = await api('POST', `/clients/${c.id}/archive`);
    if (!r.ok) return failed(r, 'Not archived');
    say(
        r.data.countsUntil
            ? `Archived. Something was sent to HMRC for them this package year, so they still count toward the package until ${day(r.data.countsUntil)}.`
            : 'Archived. Their place in the package is free now.',
        true,
    );
    await loadClients();
    await openClient(c.id);
}

async function restoreClient() {
    const c = state.client;
    const r = await api('POST', `/clients/${c.id}/restore`);
    if (!r.ok) return failed(r, 'Not restored');
    say('Restored.', true);
    await loadClients();
    await openClient(c.id);
}

async function askHmrcAgain() {
    const c = state.client;
    const r = await api('POST', `/clients/${c.id}/authorisation`);
    if (!r.ok) return failed(r, 'Not asked');
    say(askedHmrc(r.data.authorisationRequest), !!r.data.authorisationRequest?.sent);
    await openClient(c.id);
}

async function openClient(id) {
    const r = await api('GET', `/clients/${id}`);
    if (!r.ok) return failed(r, 'The client couldn’t be loaded');
    state.client = r.data;
    state.records = [];
    state.nextCursor = null;
    state.editing = null;
    const first = r.data.businesses[0]?.businessId ?? null;
    state.quarterly = { ...state.quarterly, businessId: first, periodEnd: null, year: null, preview: null, result: null };
    state.yearEnd = { ...state.yearEnd, checklist: null, calculationId: null, calculation: null, approved: false, result: null };
    renderClients();
    renderWork();
    if (state.tab === 'records') loadRecords();
    if (state.tab === 'quarterly') loadYear();
}

// ---------- The client's page ----------

function renderWork() {
    const c = state.client;
    if (!c) return;
    const tabs = [
        ['records', 'Records'],
        ['quarterly', 'Quarterly update'],
        ['yearend', 'Year end'],
    ];
    $('#work').innerHTML = `
        <div class="client-head">
            <div>
                <h1>${esc(c.firstName)} ${esc(c.lastName)}${c.archived ? ' <span class="pill warn">archived</span>' : ''}</h1>
                <p class="muted">${esc(c.nino ?? '')} · ${esc(c.email ?? '')}${c.phone ? ` · ${esc(c.phone)}` : ''}
                · HMRC: <span class="pill ${c.authorisation === 'authorised' ? 'good' : 'warn'}">${esc(c.authorisation)}</span>
                · ${c.businesses.map((b) => `${esc(b.name ?? TYPE_NAME[b.type] ?? b.type)} <code>${esc(b.businessId)}</code>`).join(', ') || 'no businesses yet'}</p>
            </div>
            <div class="client-actions">
                ${c.authorisation !== 'authorised' && !c.archived ? '<button type="button" id="ask-again">Ask HMRC again</button>' : ''}
                <button type="button" id="edit-client-open">Edit</button>
                ${c.archived ? '<button type="button" id="restore-client">Restore</button>' : '<button type="button" class="danger" id="archive-client">Archive</button>'}
            </div>
        </div>
        ${c.archived ? '<p class="notice warn">Archived: out of the practice’s lists and no longer checked with HMRC. Nothing is deleted; restore brings them back.</p>' : ''}
        <div class="tabs" role="tablist">${tabs
            .map(([id, label]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}</button>`)
            .join('')}</div>
        <div id="tab"></div>`;
    renderTab();
}

function renderTab() {
    if (state.tab === 'records') return renderRecords();
    if (state.tab === 'quarterly') return renderQuarterly();
    return renderYearEnd();
}

const businessOptions = (selected) =>
    state.client.businesses
        .map((b) => `<option value="${b.businessId}" ${b.businessId === selected ? 'selected' : ''}>${esc(b.name ?? TYPE_NAME[b.type] ?? b.type)} (${esc(b.businessId)})</option>`)
        .join('');
const typeOf = (businessId) => state.client.businesses.find((b) => b.businessId === businessId)?.type ?? 'self-employment';

// ---------- Records ----------

async function loadRecords(more = false) {
    const q = more && state.nextCursor ? `?cursor=${encodeURIComponent(state.nextCursor)}` : '';
    const r = await api('GET', `/clients/${state.client.id}/records${q}`);
    if (!r.ok) return failed(r, 'Records couldn’t be loaded');
    state.records = more ? [...state.records, ...r.data.items] : r.data.items;
    state.nextCursor = r.data.nextCursor;
    if (state.tab === 'records') renderRecords();
}

async function renderRecords() {
    const el = $('#tab');
    if (!state.client.businesses.length) {
        el.innerHTML = '<div class="card muted">HMRC doesn’t list any businesses for this client yet.</div>';
        return;
    }
    const editing = state.editing;
    const businessId = editing?.businessId ?? state.client.businesses[0].businessId;
    const cats = await categoriesFor(typeOf(businessId));
    const catOptions = (sel) =>
        `<option value="">Choose…</option>` +
        cats.categories
            .map((c) => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.label)} (${c.direction})</option>`)
            .join('') +
        `<optgroup label="Set aside (never sent)">${cats.excluded
            .map((x) => `<option value="x:${x.id}" ${`x:${x.id}` === sel ? 'selected' : ''}>${esc(x.label)}</option>`)
            .join('')}</optgroup>`;
    const label = (r) => {
        if (r.excluded) return `<span class="pill">${esc(r.excluded)}</span>`;
        const c = state.categories[r.businessType ?? typeOf(r.businessId)]?.categories.find((x) => x.id === r.category);
        return esc(c?.label ?? r.category ?? '—');
    };
    el.innerHTML = `
        <form class="card" id="record-form">
            <div class="row between"><h3>${editing ? 'Change record' : 'Add a record'}</h3>
                ${editing ? '<button type="button" class="ghost small" id="cancel-edit">Cancel</button>' : ''}</div>
            <div class="form-grid">
                <label>Business<select name="businessId">${businessOptions(businessId)}</select></label>
                <label>Date<input name="date" type="date" required value="${esc(editing?.date ?? today())}" /></label>
                <label style="grid-column: span 2">Description<input name="description" required maxlength="500" value="${esc(editing?.description ?? '')}" /></label>
                <label>Amount (£)<input name="amount" type="number" step="0.01" min="0.01" required value="${esc(editing?.amount ?? '')}" /></label>
                <label>Money<select name="direction">
                    <option value="in" ${editing?.direction === 'in' ? 'selected' : ''}>In</option>
                    <option value="out" ${editing?.direction === 'out' ? 'selected' : ''}>Out</option></select></label>
                <label style="grid-column: span 2">Category<select name="category" required>${catOptions(editing ? (editing.excluded ? `x:${editing.excluded}` : editing.category) : '')}</select></label>
                <label>Work use %<input name="workUsePercent" type="number" min="0" max="100" value="${esc(editing?.workUsePercent ?? '')}" /></label>
                ${editing ? `<label class="check"><input type="checkbox" name="checked" ${editing.checked ? 'checked' : ''} /> Checked (counts in the figures)</label>` : ''}
            </div>
            <div class="row end"><button type="submit" class="primary">${editing ? 'Save changes' : 'Add record'}</button></div>
        </form>
        <div class="card">
            <div class="row between"><h3>Records</h3><button type="button" class="ghost small" id="reload-records">Reload</button></div>
            <table class="grid">
                <thead><tr><th>Date</th><th>Description</th><th>Business</th><th>Category</th><th class="num">Amount</th><th>State</th><th></th></tr></thead>
                <tbody>${
                    state.records
                        .map(
                            (r) => `<tr>
                        <td class="mono">${esc(r.date)}</td>
                        <td>${esc(r.description)}</td>
                        <td><code>${esc(r.businessId)}</code></td>
                        <td>${label(r)}${r.workUsePercent !== null ? ` <span class="muted">${r.workUsePercent}%</span>` : ''}</td>
                        <td class="num ${r.direction}">${r.direction === 'in' ? '+' : '−'}${money(r.amount)}</td>
                        <td>${r.locked ? '<span class="pill bad">locked</span>' : r.checked ? '<span class="pill good">checked</span>' : '<span class="pill warn">to check</span>'}
                            <span class="muted">${esc(r.source ?? '')}</span></td>
                        <td style="white-space:nowrap"><button type="button" class="ghost small" data-edit="${r.id}">Edit</button>
                            <button type="button" class="danger small" data-remove="${r.id}">Remove</button></td>
                    </tr>`,
                        )
                        .join('') || '<tr><td colspan="7" class="muted">No records yet.</td></tr>'
                }</tbody>
            </table>
            ${state.nextCursor ? '<button type="button" class="ghost" id="more-records">Load more</button>' : ''}
        </div>`;
    $('#record-form select[name=businessId]').onchange = (e) => {
        state.editing = { ...(state.editing ?? {}), ...formRecord(e.target.form), category: '', excluded: null, id: state.editing?.id };
        renderRecords();
    };
}

function formRecord(form) {
    const f = new FormData(form);
    const cat = String(f.get('category') ?? '');
    const work = String(f.get('workUsePercent') ?? '');
    return {
        businessId: String(f.get('businessId')),
        date: String(f.get('date')),
        description: String(f.get('description')),
        amount: Number(f.get('amount')),
        direction: String(f.get('direction')),
        category: cat.startsWith('x:') ? undefined : cat || undefined,
        excluded: cat.startsWith('x:') ? cat.slice(2) : undefined,
        workUsePercent: work === '' ? undefined : Number(work),
        checked: f.get('checked') === 'on',
    };
}

async function saveRecord(form) {
    const r0 = formRecord(form);
    const { checked, ...record } = r0;
    if (state.editing?.id) {
        const r = await api('PATCH', `/clients/${state.client.id}/records/${state.editing.id}`, {
            ...record,
            category: record.category ?? null,
            excluded: record.excluded ?? null,
            workUsePercent: record.workUsePercent ?? null,
            checked,
        });
        if (!r.ok) return failed(r, 'The record wasn’t changed');
        say('Record changed in AATAX.', true);
    } else {
        const r = await api('POST', `/clients/${state.client.id}/records`, { records: [record] });
        if (!r.ok) return failed(r, 'The record wasn’t added');
        say('Record added to AATAX.', true);
    }
    state.editing = null;
    loadRecords();
}

async function removeRecord(id) {
    const rec = state.records.find((r) => r.id === id);
    if (!confirm(`Remove “${rec?.description}” from AATAX?`)) return;
    const r = await api('DELETE', `/clients/${state.client.id}/records/${id}`);
    if (!r.ok) return failed(r, 'The record wasn’t removed');
    say('Record removed.', true);
    loadRecords();
}

// ---------- Quarterly update ----------

/** HMRC's standard quarters, when AATAX has none saved for the business yet. */
const standardEnds = (y) => {
    const s = Number(y.slice(0, 4));
    return [`${s}-07-05`, `${s}-10-05`, `${s + 1}-01-05`, `${s + 1}-04-05`];
};

async function loadYear() {
    const q = state.quarterly;
    const r = await api('GET', `/clients/${state.client.id}/year/${q.taxYear}`);
    q.year = r.ok ? r.data : null;
    if (!r.ok) failed(r, 'The year couldn’t be loaded');
    if (state.tab === 'quarterly') renderQuarterly();
}

function quartersOf(q) {
    const saved = q.year?.businesses?.find((b) => b.businessId === q.businessId)?.quarters ?? [];
    return saved.length ? saved : standardEnds(q.taxYear).map((periodEnd) => ({ periodEnd, due: null, status: 'not known yet' }));
}

function renderQuarterly() {
    const q = state.quarterly;
    const el = $('#tab');
    if (!state.client.businesses.length) {
        el.innerHTML = '<div class="card muted">HMRC doesn’t list any businesses for this client yet.</div>';
        return;
    }
    const quarters = quartersOf(q);
    if (!q.periodEnd || !quarters.some((x) => x.periodEnd === q.periodEnd)) q.periodEnd = quarters[0]?.periodEnd ?? null;
    const p = q.preview;
    el.innerHTML = `
        <div class="card">
            <h3>Which quarter</h3>
            <div class="row">
                <label>Business<select id="q-business">${businessOptions(q.businessId)}</select></label>
                <label>Tax year<select id="q-year">${TAX_YEARS.map((y) => `<option ${y === q.taxYear ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
                <label>Quarter ending<select id="q-end">${quarters
                    .map((x) => `<option value="${x.periodEnd}" ${x.periodEnd === q.periodEnd ? 'selected' : ''}>${x.periodEnd} · ${esc(x.status)}${x.due ? ` · due ${x.due}` : ''}</option>`)
                    .join('')}</select></label>
                <button type="button" class="primary" id="q-preview">Preview from records</button>
            </div>
            <p class="muted">AATAX totals the client’s records from the start of the year to the quarter’s end, exactly as its own app does. Nothing is sent until you send it.</p>
        </div>
        ${
            p
                ? `<div class="card">
            <div class="row between"><h3>Preview · ${esc(p.period.start)} to ${esc(p.period.end)}</h3>
                ${p.correction ? '<span class="pill warn">HMRC already has this quarter: sending replaces it</span>' : ''}</div>
            <div class="figures">
                <div class="figure"><div class="k">Income</div><div class="v">${money(p.income)}</div></div>
                <div class="figure"><div class="k">Allowable expenses</div><div class="v">${money(p.allowableExpenses)}</div></div>
                <div class="figure"><div class="k">Profit</div><div class="v">${money(p.profit)}</div></div>
                <div class="figure"><div class="k">Basis</div><div class="v" style="font-size:15px">${esc(p.accountingBasis)}${p.expensesAsOneTotal ? ' · one total' : ''}</div></div>
            </div>
            ${p.warnings.length ? `<ul class="warnings">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '<p class="muted">Nothing left out.</p>'}
            <table class="grid"><thead><tr><th>Category</th><th>Kind</th><th class="num">Records</th><th class="num">Amount</th></tr></thead>
                <tbody>${p.byCategory.map((l) => `<tr><td>${esc(l.label)}</td><td>${esc(l.kind)}</td><td class="num">${l.records}</td><td class="num">${money(l.amount)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No records counted.</td></tr>'}</tbody></table>
            <details><summary>Exactly what HMRC would get</summary><pre>${esc(JSON.stringify(p.wouldSend, null, 2))}</pre></details>
            <div class="row between">
                <span class="muted mono">previewId ${esc(p.previewId)}</span>
                <button type="button" class="amber" id="q-send">Send to HMRC</button>
            </div>
        </div>`
                : ''
        }
        ${q.result ? `<div class="card"><h3>Sent</h3><pre>${esc(JSON.stringify(q.result, null, 2))}</pre></div>` : ''}`;
}

async function previewQuarter() {
    const q = state.quarterly;
    const r = await api('GET', `/clients/${state.client.id}/quarterly/${q.businessId}/preview?taxYear=${q.taxYear}&periodEnd=${q.periodEnd}`);
    q.result = null;
    if (!r.ok) {
        q.preview = null;
        renderQuarterly();
        return failed(r, 'No preview');
    }
    q.preview = r.data;
    renderQuarterly();
}

async function sendQuarter() {
    const q = state.quarterly;
    if (!confirm(`Send ${money(q.preview.income)} income and ${money(q.preview.allowableExpenses)} expenses to HMRC?`)) return;
    const r = await api('POST', `/clients/${state.client.id}/quarterly/${q.businessId}`, {
        taxYear: q.taxYear,
        periodEnd: q.periodEnd,
        fromRecords: true,
        previewId: q.preview.previewId,
    });
    if (r.status === 409 && r.error?.code === 'figures_changed') {
        q.preview = r.error.details.preview;
        renderQuarterly();
        return say('The records changed since the preview, so nothing was sent. Here’s the new preview: check it and send again.');
    }
    if (!r.ok) return failed(r, 'Not sent');
    q.result = r.data;
    q.preview = null;
    say('HMRC accepted the quarterly update.', true);
    loadYear();
}

// ---------- Year end ----------

async function loadChecklist() {
    const y = state.yearEnd;
    const r = await api('GET', `/clients/${state.client.id}/year/${y.taxYear}/checklist?refresh=true`);
    if (!r.ok) return failed(r, 'The checklist couldn’t be loaded');
    y.checklist = r.data;
    renderYearEnd();
}

function renderYearEnd() {
    const y = state.yearEnd;
    const c = y.checklist;
    const pill = (s) => `<span class="pill ${s === 'done' ? 'good' : s === 'blocked' || s === 'todo' ? 'warn' : ''}">${esc(s)}</span>`;
    const steps = (list) => `<ul class="steps">${list.map((s) => `<li><span>${esc(s.id)}${s.detail ? ` <span class="muted">· ${esc(s.detail)}</span>` : ''}</span>${pill(s.state)}</li>`).join('')}</ul>`;
    $('#tab').innerHTML = `
        <div class="card">
            <div class="row">
                <label>Tax year<select id="y-year">${TAX_YEARS.map((t) => `<option ${t === y.taxYear ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
                <button type="button" class="primary" id="y-check">Check with HMRC</button>
            </div>
            ${
                c
                    ? `<p>${c.filed ? '<span class="pill good">Filed</span>' : c.ready ? '<span class="pill good">Ready to file</span>' : '<span class="pill warn">Not ready</span>'}
                        ${c.yearEnded ? '' : '<span class="pill warn">Tax year not ended</span>'}</p>
                       ${c.blocking?.length ? `<ul class="warnings">${c.blocking.map((b) => `<li>${esc(typeof b === 'string' ? b : JSON.stringify(b))}</li>`).join('')}</ul>` : ''}`
                    : '<p class="muted">Check with HMRC to see what’s left before the return can be filed.</p>'
            }
        </div>
        ${
            c
                ? `<div class="card"><h3>Each business</h3>
            ${c.businesses
                .map(
                    (b) => `<div><div class="row between"><b>${esc(b.name ?? b.businessId)}</b>
                    <button type="button" class="small" data-annual="${b.businessId}">Confirm setup · nothing to claim</button></div>${steps(b.steps)}</div>`,
                )
                .join('')}
            <h3>The client</h3>${steps(c.steps)}
            <div class="row">
                <button type="button" class="small" data-confirm="otherIncome">No other income to report</button>
                <button type="button" class="small" data-confirm="losses">Losses dealt with</button>
            </div></div>`
                : ''
        }
        <div class="card">
            <h3>Calculate and file</h3>
            <div class="row">
                <label class="check"><input type="checkbox" id="y-amend" ${y.amend ? 'checked' : ''} /> An amendment to a filed return</label>
                <button type="button" class="primary" id="y-calc">Ask HMRC to calculate</button>
                ${y.calculationId ? '<button type="button" id="y-get">Get the calculation</button>' : ''}
            </div>
            ${y.calculationId ? `<p class="muted mono">calculationId ${esc(y.calculationId)}</p>` : ''}
            ${
                y.calculation
                    ? `<div class="figures"><div class="figure"><div class="k">Tax due</div><div class="v">${money(y.calculation.taxDue)}</div></div>
                        <div class="figure"><div class="k">Type</div><div class="v" style="font-size:15px">${esc(y.calculation.type)}</div></div></div>
                       <details><summary>HMRC’s calculation</summary><pre>${esc(JSON.stringify(y.calculation.hmrc, null, 2))}</pre></details>
                       <label class="check"><input type="checkbox" id="y-approved" ${y.approved ? 'checked' : ''} />
                           The client has seen this calculation and approved it.</label>
                       <div class="row end"><button type="button" class="amber" id="y-declare" ${y.approved ? '' : 'disabled'}>File the tax return with HMRC</button></div>`
                    : ''
            }
            ${y.result ? `<pre>${esc(JSON.stringify(y.result, null, 2))}</pre>` : ''}
        </div>`;
}

async function yearEndCall(method, path, body, done) {
    const y = state.yearEnd;
    const r = await api(method, `/clients/${state.client.id}/year/${y.taxYear}${path}`, body);
    if (!r.ok) return failed(r, 'HMRC/AATAX said no');
    say(done, true);
    return r.data;
}

async function getCalculation() {
    const y = state.yearEnd;
    for (let i = 0; i < 6; i++) {
        const r = await api('GET', `/clients/${state.client.id}/year/${y.taxYear}/calculations/${y.calculationId}`);
        if (r.ok) {
            y.calculation = r.data;
            return renderYearEnd();
        }
        if (r.error?.code !== 'calculation_not_ready') return failed(r, 'No calculation');
        say('HMRC is still working it out…', true);
        await new Promise((res) => setTimeout(res, 2500));
    }
    say('HMRC hasn’t finished yet. Try “Get the calculation” again in a moment.');
}

// ---------- Settings and the call log ----------

async function openSettings() {
    const s = await (await fetch('/local/settings')).json();
    const f = $('#settings-form');
    f.baseUrl.value = s.baseUrl;
    f.actingUser.value = s.actingUser;
    f.apiKey.value = '';
    $('#key-start').textContent = s.hasKey ? `(saved: ${s.keyStart})` : '(none saved)';
    $('#settings').showModal();
}
async function saveSettings(e) {
    e.preventDefault();
    const f = e.target;
    await fetch('/local/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: f.baseUrl.value, actingUser: f.actingUser.value, apiKey: f.apiKey.value }),
    });
    $('#settings').close();
    await loadMe();
    await loadClients();
}
async function openLog() {
    const rows = await (await fetch('/local/log')).json();
    $('#log-rows').innerHTML =
        rows
            .map(
                (c) => `<tr><td class="mono">${esc(c.at.slice(11, 19))}</td><td class="mono">${esc(c.method)} ${esc(c.path)}</td>
            <td><span class="pill ${c.status < 300 ? 'good' : c.status < 500 ? 'warn' : 'bad'}">${c.status}</span></td>
            <td class="mono">${esc(c.code ?? '')}</td><td class="num">${c.ms}</td><td class="mono muted">${esc(c.requestId ?? '')}</td></tr>`,
            )
            .join('') || '<tr><td colspan="6" class="muted">No calls yet.</td></tr>';
    $('#log').showModal();
}

// ---------- Wiring ----------

document.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.client) return openClient(d.client);
    if (d.open === 'settings') return openSettings();
    if (d.open === 'log') return openLog();
    if ('close' in d) return t.closest('dialog').close();
    if (d.tab) {
        state.tab = d.tab;
        renderWork();
        if (d.tab === 'records') loadRecords();
        if (d.tab === 'quarterly') loadYear();
        return;
    }
    if (d.edit) {
        state.editing = state.records.find((r) => r.id === d.edit);
        return renderRecords();
    }
    if (d.remove) return removeRecord(d.remove);
    if (d.annual)
        return (await yearEndCall('PUT', `/annual/${d.annual}`, { setupConfirmed: true, nothingToClaim: true }, 'Business confirmed for year end.')) && loadChecklist();
    if (d.confirm)
        return (await yearEndCall('POST', '/confirm', { [d.confirm]: true }, 'Confirmed.')) && loadChecklist();
    if (d.open === 'add-client') return $('#add-client').showModal();
    switch (t.id) {
        case 'edit-client-open':
            return openEdit();
        case 'archive-client':
            return archiveClient();
        case 'restore-client':
            return restoreClient();
        case 'ask-again':
            return askHmrcAgain();
        case 'reload-clients':
            return loadClients();
        case 'reload-records':
            return loadRecords();
        case 'more-records':
            return loadRecords(true);
        case 'cancel-edit':
            state.editing = null;
            return renderRecords();
        case 'q-preview':
            return previewQuarter();
        case 'q-send':
            return sendQuarter();
        case 'y-check':
            return loadChecklist();
        case 'y-calc': {
            const y = state.yearEnd;
            const r = await yearEndCall('POST', '/calculate', y.amend ? { amend: true } : {}, 'HMRC is calculating.');
            if (r) {
                y.calculationId = r.calculationId;
                y.calculation = null;
                y.approved = false;
                renderYearEnd();
                getCalculation();
            }
            return;
        }
        case 'y-get':
            return getCalculation();
        case 'y-declare': {
            const y = state.yearEnd;
            const r = await yearEndCall(
                'POST',
                '/declare',
                { calculationId: y.calculationId, clientApproved: true, approvedAt: new Date().toISOString(), ...(y.amend ? { amend: true } : {}) },
                'The tax return is filed with HMRC.',
            );
            if (r) {
                y.result = r;
                renderYearEnd();
            }
        }
    }
});

document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'show-archived') return renderClients();
    if (t.id === 'q-business') state.quarterly.businessId = t.value;
    if (t.id === 'q-year') {
        state.quarterly.taxYear = t.value;
        state.quarterly.periodEnd = null;
        state.quarterly.preview = null;
        return loadYear();
    }
    if (t.id === 'q-end') state.quarterly.periodEnd = t.value;
    if (['q-business', 'q-end'].includes(t.id)) {
        state.quarterly.preview = null;
        return renderQuarterly();
    }
    if (t.id === 'y-year') {
        state.yearEnd = { ...state.yearEnd, taxYear: t.value, checklist: null, calculationId: null, calculation: null, result: null };
        return renderYearEnd();
    }
    if (t.id === 'y-amend') state.yearEnd.amend = t.checked;
    if (t.id === 'y-approved') {
        state.yearEnd.approved = t.checked;
        $('#y-declare').disabled = !t.checked;
    }
});

document.addEventListener('submit', (e) => {
    if (e.target.id === 'record-form') {
        e.preventDefault();
        saveRecord(e.target);
    }
    if (e.target.id === 'settings-form') saveSettings(e);
    if (e.target.id === 'add-client-form') {
        e.preventDefault();
        addClient(e.target);
    }
    if (e.target.id === 'edit-client-form') {
        e.preventDefault();
        editClient(e.target);
    }
});

await loadMe();
await loadClients();
