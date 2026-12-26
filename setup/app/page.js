'use strict';
{
const $ = (s) => document.querySelector(s);
const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt()};`);
const call = (name, ...args) => window.setup.call(name, ...args);
const ICON = '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="5" y="7" width="38" height="31" rx="6" fill="#ffc62b" stroke="#1b1b1b" stroke-width="2.5"/><path d="M10 13h12v11H10zM26 13h12v11H26z" fill="#d9f0f5" stroke="#1b1b1b" stroke-width="2"/><path d="M5 29h38" stroke="#1b1b1b" stroke-width="2.5"/><circle cx="14" cy="38" r="5" fill="#1b1b1b"/><circle cx="34" cy="38" r="5" fill="#1b1b1b"/></svg>';
const HOMEPAGE = 'https://github.com/Hymlock/Portable-AI-Bus';
const STEPS = ['Welcome', 'Computer check', 'Choose', 'Review', 'Install', 'Start the bus'];
const S = { view: 'wizard', page: 'home', step: 0, on: [], pc: null, bus: '', icon: true, installed: false, busMsg: '', dirMsg: '', drive: '', own: false, dir: '', licence: false,
  jobs: [], state: {}, results: null, progress: null, asst: false, by: false, look: false, basic: false, stopping: false, proj: '', me: '', run: 'off', projects: null, offer: null, gone: null, ours: [], bg: [], rm: { data: false, shared: false, tools: [] }, text: '', note: '' };
let ALL = [], BY = {}, models = { items: [] };

// ---------- what there is, what fits, how much room it needs ----------
function build(catalog) {
  const facts = Object.fromEntries(catalog.map((c) => [c.id, c]));
  for (const g of GROUPS) {
    g.i = g.i.filter((i) => !i.fromList);
    for (const i of g.i) Object.assign(i, { s: i.own || i.use ? 0 : facts[i.id]?.size ?? i.s ?? null, src: facts[i.id]?.source ?? '', lic: facts[i.id]?.licence ?? '', acceptance: facts[i.id]?.acceptance ?? [], page: facts[i.id]?.source ?? '' });
    if (g.list) g.i = g.i.flatMap((i) => [i, ...models.items.filter((m) => i.use && m.use === i.use).map((m) => ({
      id: m.id, n: m.name, d: m.text, s: m.files.reduce((a, f) => a + f.bytes, 0) / 1e9, p: i.id, g: m.gpuGb ?? 0, m: 1, fromList: 1, lic: m.licence, about: m.gpuFrom !== 'maker', page: m.licensePage ?? m.page, src: m.page, free: m.business !== false, kind: m.group ?? m.use }))]);
  }
  ALL = GROUPS.flatMap((g) => g.i); BY = Object.fromEntries(ALL.map((i) => [i.id, i]));
}
const both = (l) => new Intl.ListFormat('en-GB').format(l);
const has = (id) => id === 'bus' ? S.installed : Boolean(S.pc?.have?.[id]), on = (id) => S.on.includes(id);
const gb = (n) => (n === null || n === undefined ? '' : n === 0 ? '' : n < 1 ? Math.max(10, Math.round(n * 100) * 10) + ' MB' : (n < 10 ? +n.toFixed(1) : Math.round(n)) + ' GB');
const free = (d) => S.pc.drives[d]?.freeGb ?? 0, drives = () => Object.keys(S.pc.drives).sort();
const roomy = () => drives().reduce((a, b) => (free(b) > free(a) ? b : a));
const kids = (id) => ALL.filter((i) => i.p === id);
// A "24 GB" card reports a little less, because the driver keeps some for itself.
const card = () => (S.pc?.gpu?.gb ? Math.ceil(S.pc.gpu.gb / 2) * 2 : 0);
const need1 = (i) => (i.use ? Math.min(...kids(i.id).map(need1), 99) : i.g || 0);
const why = (i) => { const g = need1(i); if (g === 99 || g <= card()) return ''; return `Needs a graphics card with ${i.use ? 'at least ' : i.about ? 'about ' : ''}${g} GB of its own memory. ` + (card() ? `Yours has ${card()} GB.` : 'This computer has none.'); };
const best = (i) => { if (!i.g || why(i)) return false; const same = kids(i.p).filter((k) => k.kind === i.kind && !why(k)); return same.find((k) => k.g === Math.max(...same.map((x) => x.g))) === i; };
const picks = () => ALL.filter((i) => !has(i.id) && (i.req || on(i.id)));
const systemDrive = () => S.suggestion[0];
const modelDir = () => (S.own ? S.dir : `${S.drive}:\\AI Models`);
const drive = (i) => (i.m && i.id !== 'hear' || i.id === 'comfy' ? modelDir()[0]?.toUpperCase() : i.id === 'bus' ? S.bus[0]?.toUpperCase() : systemDrive());
const need = () => { const n = {}; for (const d of drives()) n[d] = 0; for (const i of picks()) if (drive(i) in n) n[drive(i)] += i.s ?? 0; return n; };
const unsized = () => picks().filter(i=>i.s===null);
const anyAI = () => ALL.some((i) => i.ai && (on(i.id) || has(i.id)));
function block() {
  if(S.pc?.oldNode)return 'Update Node.js to version 22 or newer, then check this computer again.';
  const n = need();
  for (const d in n) if (n[d] > free(d)) return `Drive ${d}: is too small for this. Untick about ${gb(n[d] - free(d))}${drives().length > 1 && picks().some((i) => i.m) ? ', or put the models on another drive' : ''}.`;
  return anyAI() ? '' : 'Choose at least one assistant to go on.';
}
// ComfyUI's add-ons and the C++ kit are fetched with Git.
const USES_GIT = ['comfy', 'cpp'];
const needs = () => { if (!has('git') && !on('git') && USES_GIT.some(on)) S.on.push('git'); };
function toggle(id) {
  S.licence = false;
  if (on(id)) { const drop = [id]; for (let k = 0; k < drop.length; k++) drop.push(...kids(drop[k]).map((i) => i.id)); S.on = S.on.filter((x) => !drop.includes(x)); }
  else { for (let i = BY[id]; i; i = BY[i.p]) if (!on(i.id) && !has(i.id)) S.on.push(i.id); }
  needs();
}
const btn = (a, t, c = '', dis = '', more = '') => `<button data-a="${a}" class="${c}" ${dis ? 'disabled' : ''} ${more}>${t}</button>`;
const link = (url, t) => (typeof url === 'string' && url.startsWith('https://') ? `<button class="link" data-a="open" data-url="${esc(url)}">${esc(t)}</button>` : esc(t));

// ---------- the pages ----------
const row = (i) => {
  const no = why(i), h = has(i.id), d = i.p ? (BY[i.p].p ? 2 : 1) : 0, lock = no || h || i.req || (i.id === 'git' && USES_GIT.some(on)), size = i.s === null ? 'Size not known' : gb(i.s);
  return `<label class="row k${d} ${lock ? 'off' : ''}" for="c-${esc(i.id)}"><input type="checkbox" id="c-${esc(i.id)}" data-t="${esc(i.id)}" ${h || i.req || on(i.id) ? 'checked' : ''} ${lock ? 'disabled' : ''}><span><b>${esc(i.n)}</b>${best(i) && !h ? '<span class="tag">Best fit for your card</span>' : ''}<small>${esc(i.d)}</small>${no ? `<small class="warn">${no}</small>` : ''}${i.id === 'comfy' && !card() && !h ? '<small class="warn">It opens on this computer, but making anything would be very slow.</small>' : ''}${i.id === 'git' && !h && USES_GIT.some(on) ? `<small>Needed for ${esc(USES_GIT.filter(on).map(nameOf).join(' and '))}.</small>` : ''}${i.id === 'voice' && on('voice') && !on('hear') && !has('hear') ? '<small class="warn">Joint voice won\'t work until you add a speech model.</small>' : ''}</span><span class="sz">${h ? '<span class="ok">Already installed</span>' : i.req ? (size ? size + ', required' : 'Required') : size}</span></label>`;
};
const facts = () => { const p = S.pc, have = ALL.filter((i) => has(i.id) && i.id !== 'bus').map((i) => i.n); return [['Windows', p.windows ? `Windows ${Number(p.windows.split('.')[2]) >= 22000 ? 11 : 10}` : 'Not known'], ['Processor', p.cpu], ['Memory', `${Math.round(p.ramGb)} GB`], ['Graphics card', p.gpu ? `${p.gpu.name}, ${card()} GB of its own memory` : 'No separate card'], ['Free space', drives().map((d) => `${d}: ${Math.round(free(d))} GB`).join(', ')], ['Already installed', have.join(', ') || 'None of the tools on our list']]; };
const verdict = () => (card() >= 24 ? 'This computer can run every tool on the list, including the large models.' : card() ? 'This computer can run all the tools and the smaller models. Models that are too large for it will be greyed out.' : 'All the tools will work. Picture, video and sound models need a separate graphics card, so they will be greyed out.');
const nameOf = (id) => BY[id]?.n ?? id;
const large = () => picks().filter(i => i.id === 'comfy' || i.m && i.id !== 'hear');
function where() {
  const m = large(); if (!m.length) return '';
  const what = !m.some(i=>i.id==='comfy') ? 'your models' : m.length>1 ? 'ComfyUI and your models' : 'ComfyUI';
  const best = roomy(), sorted = [best, ...drives().filter((d) => d !== best)];
  return `<div class="field"><h2>Where should ${what} go?</h2><p style="margin:0">This needs a lot of space. If you change nothing, setup puts ${what} (${gb(m.reduce((a, i) => a + i.s, 0))}) in <b>${best}:\\AI Models</b>${sorted.length > 1 ? ', because that drive has the most free space' : ''}.</p><label for="drv">Choose a folder</label><select id="drv">${sorted.map((d, k) => `<option value="${d}" ${!S.own && d === S.drive ? 'selected' : ''}>${d}:\\AI Models (${Math.round(free(d))} GB free${k ? '' : ', suggested'})</option>`).join('')}<option value="own" ${S.own ? 'selected' : ''}>Another folder that I choose</option></select>${S.own ? `<label for="dir">Your own folder</label><div class="pick"><input id="dir" autocomplete="off" spellcheck="false" value="${esc(S.dir)}" placeholder="${best}:\\My models">${btn('browse', 'Browse…')}</div><span id="dirmsg" role="status" class="warn">${esc(S.dirMsg)}</span>` : ''}</div>`;
}
const dirProblem = () => (S.own && large().length && !(/^[a-z]:\\[^<>:"|?*]/i.test(S.dir) && drives().includes(S.dir[0].toUpperCase())) ? `Type a folder on a drive of this computer, for example ${roomy()}:\\My models.` : '');
const licensed = () => [...new Map(picks().filter(i => !i.own && i.id !== 'bus').flatMap(i => i.fromList ? [{id:i.id,name:i.n,source:i.page || i.src,licence:i.lic}] : i.acceptance || []).map(i=>[i.id,i])).values()];
const P = [
  () => `<h1>Welcome to the Portable AI Bus</h1><p>The bus lets different AI assistants work together on one project on your computer. You choose which ones, and you can add more later.</p><p>Setup checks your computer, then shows one list with everything you can add. <b>You choose first. Nothing is installed until you press Install.</b></p><div class="field"><h2>Where do you want the bus installed?</h2><p style="margin:0">The program goes in here. Your projects, the folders that you work in, stay where they are. Not sure? Keep it.</p><label for="busdir">Folder for the bus</label><div class="pick"><input id="busdir" autocomplete="off" spellcheck="false" value="${esc(S.bus)}">${btn('browse', 'Browse…')}</div><span id="busmsg" role="status" class="warn">${esc(S.busMsg)}</span><label class="tick" for="icon"><input type="checkbox" id="icon" ${S.icon ? 'checked' : ''}> Put an icon on my desktop</label><p class="dim" style="margin:0;font-size:14px">You don't need the icon to use the bus. It opens a small window where you can start or pause the bus and add more tools. You can also start the bus from your assistant's chat, from VS Code or by typing a command.</p></div><p>If you only want the bus itself, skip the choices. You can open this setup again later to add more.</p>${S.ours.length ? `<p>Tools from an earlier setup are still here. ${btn('uninst','Remove tools')}</p>` : ''}<p>${btn('skip', 'Skip and install only the bus', '', S.busMsg)}</p><p class="dim" style="margin-top:22px">Free and open source, under the MIT license.</p>`,
  () => `<h1>${S.pc?.oldNode ? 'Node.js needs attention first' : S.pc ? 'Computer checked' : 'Checking your computer…'}</h1><p>Setup only looks. It changes nothing here.</p>${S.pc?.oldNode ? `<p class="warn">Setup found Node.js, but could not find a supported version (22 or newer). It does not replace your existing installation because other programs may use it. Update it from its official page, then press Check again.</p><p>${link('https://nodejs.org/en/download','Open the Node.js download page')} ${btn('recheck','Check again','go')}</p>` : ''}${S.note ? `<p class="warn">${esc(S.note)}</p><p>${btn('recheck', 'Check again')}</p>` : ''}<ul class="checks">${(S.pc ? facts() : ['Windows', 'Processor', 'Memory', 'Graphics card', 'Free space', 'Already installed'].map((n) => [n, 'Checking…'])).map((f) => `<li class="${S.pc ? '' : 'wait'}"><span class="ok">${S.pc ? '✓' : ''}</span><b>${f[0]}</b><span>${esc(f[1])}</span></li>`).join('')}</ul>${S.pc ? `<p>${verdict()}</p>` : ''}`,
  () => `<h1>Choose what to install</h1><p>Tick everything you want now. At the end of the list, you choose who installs it: this setup, or an AI assistant you already use.</p><div class="quick">${btn('all', 'Tick all tools, no models')}${btn('none', 'Clear my ticks')}</div>${GROUPS.map((g) => `<section><h2>${g.t}</h2>${g.d ? `<p class="dim">${g.d}</p>` : '<p></p>'}${g.list ? `<div class="note">${models.from === 'online' ? `<b>Model list updated ${esc(new Date(models.updated + 'T12:00').toLocaleDateString('en-US', { dateStyle: 'long' }))}</b><br>Setup reads this list online each time it opens, so new models show up without a new version of setup.` : '<b>The online model list can\'t be reached right now.</b><br>You are seeing the list that came with setup, so newer models may be missing. You can look for them in ComfyUI\'s Manager.'}</div>` : ''}${g.i.map((i) => (i.fromList && kids(i.p)[0] === i ? '<div class="ex"><b>Example models available</b><br><span class="dim">You can also choose other models in ComfyUI itself.</span></div>' : '') + row(i)).join('')}</section>`).join('')}<section id="who"><h2>Who should install it?</h2><p></p><div class="two"><div><h3>This setup</h3><p>It downloads and installs what you ticked. Programs go to their usual places; for ComfyUI and models you can choose a folder on the next page.</p><ol><li>Check your choices on the next page.</li><li>Press Install.</li><li>Setup does the rest.</li></ol>${btn('next', 'Use this setup', 'go', block())}${block() ? `<p class="warn" style="margin:8px 0 0">${block()}</p>` : ''}</div><div><h3>Your own AI assistant</h3><p>Choose this if your computer is set up in its own way, for example with tools in special folders. Your assistant can look at that first and fit the install to it.</p><p>You need an assistant that can already run commands on this computer, such as Claude Code or Codex.</p><ol><li>Get a ready-made text that lists what you ticked.</li><li>Paste it into your assistant.</li><li>It shows you a plan and waits for your yes.</li><li>Setup follows along, checks the result and shows you how to start the bus.</li></ol>${btn('text', 'Get the text for my assistant')}</div></div></section>`,
  () => {
    const l = picks(), n = need(), all = licensed(), unknown = unsized(), sum=gb(Object.values(n).reduce((a,b)=>a+b,0));
    return `<h1>Check your choices</h1><p>Nothing has been installed yet. Go back to change anything.</p><table class="sum">${l.map((i) => `<tr><td>${esc(i.n)}${i.id === 'bus' ? ` <span class="dim">in ${esc(S.bus)}</span>` : ''}${i.m ? ' <span class="dim">(model)</span>' : ''}</td><td>${i.own ? 'You install it' : i.s === null ? 'Size not known' : gb(i.s) || 'Included'}</td></tr>`).join('') || '<tr><td>Everything you chose is already installed.</td><td></td></tr>'}<tr><td><b>Space needed</b></td><td><b>${sum ? 'At least '+sum : unknown.length ? 'Not known' : 'None'}</b></td></tr></table>${unknown.length ? `<p class="warn">Sizes are not known for ${esc(both(unknown.map(i=>i.n)))}. They are not counted in the total.</p>` : ''}<p class="dim">Programs can need more free space after download and installation.</p>${where()}${l.filter((i) => i.fromList && !i.free).map((i) => `<p class="warn">${esc(i.n)} may not be used for paid or business work.</p>`).join('')}${all.length ? `<div class="field"><h2>Licenses</h2><p style="margin:0">Each program and model comes from its own maker and has its own license: ${all.map((i) => link(i.source, `${i.name}${i.licence ? ` (${i.licence})` : ''}`)).join(', ')}.</p><label class="tick" for="lic"><input type="checkbox" id="lic" ${S.licence ? 'checked' : ''}> I accept the licenses of what I chose</label></div>` : ''}<p class="dim">Windows may ask you to allow some of these programs. It names the program each time.</p>`;
  },
  () => {
    if (S.asst) {
      const done = new Map((S.report?.items ?? []).map((r) => [r.name.toLowerCase(), r]));
      const st = (id) => done.get(nameOf(id).toLowerCase());
      const some = done.size > 0;
      return `<h1>${some ? 'Your assistant is installing' : 'Waiting for your assistant'}</h1><p>${some ? 'Setup follows along here. When the last tool is done, it checks each one and shows you how to start the bus.' : 'Paste the text into your assistant and say yes to its plan. This page moves on by itself.'}</p><ul class="jobs">${S.jobs.map((x) => { const r = st(x); return `<li class="${r ? '' : 'wait'}"><span class="ok">${r?.status === 'installed' ? '✓' : ''}</span><span>${esc(nameOf(x))}</span><span class="${r?.status === 'failed' ? 'warn' : 'dim'}">${r ? { installed: 'Installed', skipped: 'Skipped', failed: 'Failed' }[r.status] : x === 'bus' ? 'Setup adds it at the end' : 'Waiting'}</span></li>`; }).join('')}</ul><div class="note" style="margin-top:18px"><b>How setup knows</b><br>The text asks your assistant to write each result into a small file that setup reads. Setup then looks for each tool itself, so it doesn't only take the assistant's word for it.</div><div class="note" style="margin-top:12px"><b>Lost the text?</b><br>Show it again here, or open the copy that setup saved in your Documents folder: <b>Portable AI Bus instructions.txt</b>. Pasting it a second time is safe, because your assistant keeps what is already installed.<p style="margin:10px 0 0">${btn('text', 'Show the text again')}</p></div><p class="dim">You can close this window. Your assistant carries on, and setup continues here when you open it again.</p>`;
    }
    if (S.results) {
      const bad = S.results.filter((r) => r.status !== 'installed' && r.status !== 'already');
      return `<h1>Some things are missing</h1><p>Everything else is installed. You can try the rest again, or go on and add it later.</p><ul class="jobs">${bad.map((r) => `<li><span class="warn">!</span><span>${esc(nameOf(r.id))}<span class="why">${esc(r.reason ?? 'It wasn\'t found on this computer.')}</span></span><span>${BY[r.id]?.page ? link(BY[r.id].page, 'Official page') : ''}</span></li>`).join('')}</ul>`;
    }
    const q = progress();
    return `<h1>${S.stopping ? 'Stopping…' : 'Installing'}</h1><p>${S.stopping ? 'Setup finishes the tool it is working on, so that nothing is left half done.' : 'You can keep using your computer. If Windows asks whether a program may make changes, that is one of the tools below.'}</p><div class="meter big" role="progressbar" aria-label="Install progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(q.pct)}"><i id="bar" style="width:${q.pct}%"></i></div><p id="ptext">${q.text}</p><ul class="jobs" id="plist">${q.list}</ul>`;
  },
  () => ways()];
/** What the installing page and the update show while they work. */
function progress() {
    const p = S.progress ?? {}, part = p.total ? Math.min(1, p.done / p.total) : null, count = S.jobs.filter((x) => S.state[x] === 'done').length, pct = S.jobs.length ? (count + (part ?? 0)) / S.jobs.length * 100 : 0;
    if (S.loading) return { pct: (part ?? 0) * 100, text: p.total ? `${gb(Math.max(0.01, p.done / 1e9))} of ${gb(p.total / 1e9)}` : 'Starting…', list: '' };
    return { pct, text: `${p.id ? `${p.phase === 'downloading' ? 'Downloading' : 'Setting up'} ${esc(nameOf(p.id))}${p.phase === 'downloading' && p.total ? `: ${gb(Math.max(0.01, p.done / 1e9))} of ${gb(p.total / 1e9)}` : ''}` : 'Starting…'}${p.id && p.phase !== 'downloading' && Date.now() - S.since >= 60000 ? '. This one is still working. On some computers Windows checks every part of a program first, and that can take up to 20 minutes.' : ''}`, list: S.jobs.map((x) => { const s = S.state[x]; return `<li class="${s ? '' : 'wait'}"><span class="${s === 'failed' ? 'warn' : 'ok'}">${s === 'done' ? '✓' : s === 'failed' ? '!' : ''}</span><span>${esc(nameOf(x))}</span><span class="dim">${{ done: 'Done', failed: 'Not installed', now: 'Working…' }[s] ?? 'Waiting'}</span></li>`; }).join('') };
}
/** Changes only the bar and the words, so that a button keeps still under the mouse. */
let painted = 0, waitingPaint = 0, slow = 0;
function paint() {
  const late = 250 - (Date.now() - painted);
  if (late > 0) { waitingPaint ||= setTimeout(paint, late); return; }
  clearTimeout(waitingPaint); waitingPaint = 0; painted = Date.now();
  const bar = $('#bar'), list = $('#plist'), q = bar && progress();
  if (!bar) return;
  bar.style.width = `${q.pct}%`; bar.parentElement.setAttribute('aria-valuenow', Math.round(q.pct));
  $('#ptext').textContent = ''; $('#ptext').insertAdjacentHTML('beforeend', q.text);
  if (list && list.dataset.now !== q.list) { list.innerHTML = q.list; list.dataset.now = q.list; }
}

function foot() {
  const g = '<span class="gap"></span>';
  return [() => `${g}${btn('x', 'Cancel')}${btn('next', 'Next', 'go', S.busMsg)}`,
    () => `${g}${S.installed ? '' : btn('back', 'Back')}${btn('x', 'Cancel')}${btn('next', 'Next', 'go', !S.pc || S.pc.oldNode)}`,
    () => `${g}${S.installed ? btn('home', 'Back') : btn('back', 'Back')}${btn('x', 'Cancel')}${btn('next', 'Next', 'go', block())}`,
    () => `${g}${btn('back', 'Back')}${btn('x', 'Cancel')}${btn('install', 'Install', 'go', block() || dirProblem() || (licensed().length && !S.licence))}`,
    () => (S.asst ? `${g}${btn('back2', 'Back to the list')}${btn('check', 'My assistant is finished', 'go')}` : S.results ? `${g}${btn('retry', S.by ? 'Let setup install it' : 'Try again')}${btn('goon', 'Go on without it', 'go', !S.installed)}` : `${g}${btn('x', 'Stop', '', S.stopping)}`),
    () => `${g}${btn(S.look ? 'panel' : 'close', S.look ? 'Close' : 'Finish', 'go')}`][S.step]();
}
function space() {
  if (S.step !== 2 || !S.pc) return '';
  const n = need(), b = block(), sys = systemDrive(), u=unsized();
  return `<div id="space">${Object.keys(n).map((d) => { const over = n[d] > free(d); return n[d] || d === sys || u.some(i=>drive(i)===d) ? `<div class="t"><span>${u.some(i=>drive(i)===d) ? 'At least ' : ''}<b>${gb(n[d]) || '0 MB'}</b> of ${Math.round(free(d))} GB free on drive ${d}:</span></div><div class="meter ${over ? 'bad' : ''}"><i style="width:${Math.min(100, n[d] / (free(d) || 1) * 100)}%"></i></div>` : ''; }).join('')}<div role="status" class="${b ? 'warn' : 'dim'}" style="margin-top:6px">${b || (free(sys) - n[sys] < 15 ? 'This leaves little space for your own files.' : 'The known estimates fit.')}${u.length ? ` Sizes are not known for ${esc(both(u.map(i=>i.n)))}. They are not counted here.` : ''} Programs can need more space after installation.</div></div>`;
}
const team = () => ALL.filter((i) => i.ai && (has(i.id) || i.own && S.state.other));
const seatOf = (i) => (i.own ? 'helper' : i.id);
// A checked box is the owner's explicit confirmation that this assistant is signed in and may run unattended.
const spare = (me) => team().filter((i) => i !== me && !i.own);
const ticked = (me) => spare(me).filter((i) => S.bg.includes(i.id)).slice(0, 2);
const helpers = (me) => {
  const all = spare(me), now = ticked(me);
  return all.length ? `<div class="field" role="group" aria-label="Background assistants"><b>Who may also work in the background?</b><p class="warn">They change files and run programs without asking you. Copy your project first.</p><p class="dim">Tick up to two only if you have already signed in to them and want them to work without asking. They use your own plan or credit. Leave them unticked if you are not sure.</p>${all.map((i) => `<label class="tick" for="b-${i.id}"><input type="checkbox" id="b-${i.id}" data-b="${i.id}" ${now.includes(i) ? 'checked' : ''} ${now.length >= 2 && !now.includes(i) ? 'disabled' : ''}> I have signed in to ${esc(i.n)} and allow it to work in the background.</label>`).join('')}</div>` : '';
};

// Which assistants take part in a call is the user's own choice, so their assistant asks and fills in the settings.
const voiceText = () => { const v = S.pc.have.voice; return `Prepare joint voice for this project. The guide is ${S.bus}\\docs\\JOINT-VOICE.md. The setting "python" is ${v.python}, and "models" is ${v.models}. Ask me which voice assistants take part, show me the settings before you save them, and don't turn joint voice on until I say so.`; };
/** What the user still has to know about a tool: where it is, how to open it, or that Windows wants a restart. */
const hints = () => { const all = S.notes ?? [], models = all.find((n) => n.kind === 'models'), comfy = all.find((n) => n.kind === 'comfy'), again = all.filter((n) => n.kind === 'restart').map((n) => n.name);
  return (again.length ? `<div class="way"><h3>Restart Windows</h3><p>${esc(both(again))} ${again.length > 1 ? 'are' : 'is'} ready after the next restart.</p></div>` : '')
    + (comfy ? `<div class="way"><h3>Open ComfyUI</h3><p>Double-click this file. A page opens in your browser.</p><p><code>${esc(comfy.path)}</code></p></div>` : '')
    + (models ? `<div class="way"><h3>Show your models to ComfyUI</h3><p>Your models are in ${esc(models.dir)}. Setup didn't change the ComfyUI that you already had, so tell it about this folder: ask your assistant to add this to <code>extra_model_paths.yaml</code> in ComfyUI's folder. Then restart ComfyUI.</p><pre>${esc(`ai_models:\n  base_path: ${JSON.stringify(models.dir)}\n${['checkpoints', 'diffusion_models', 'text_encoders', 'vae', 'clip_vision', 'loras', 'audio_encoders'].map((x) => `  ${x}: ${x}`).join('\n')}`)}</pre></div>` : ''); };
const voice = () => (S.pc?.have?.voice?.python ? `<h2 style="margin:26px 0 0">Joint voice</h2>
<div class="way"><p>Joint voice needs a few settings once in each project. When the bus runs there, paste this to your assistant:</p><blockquote id="sayvoice">${esc(voiceText())}</blockquote><p>When you turn on joint voice for the first time, your assistant asks if you also want to say "mute microphone". That needs a virtual microphone, and it sets one up with you. You can say no.</p><p>${btn('voicecopy', 'Copy')} <span id="saidvoice" role="status" class="ok"></span></p></div>` : '');
function ways() {
  const t = team(), me = t.find((i) => i.id === S.me) ?? t[0] ?? BY.claude, bg = ticked(me), names = both(bg.map((i) => i.n)), own = me.own;
  const typed = !own && ['npm','PATH'].includes(S.pc?.have?.[me.id]?.how);
  const first = bg.length ? `Use the Portable AI Bus in this project. Ask ${bg[0].n} to reply with the words: ready, maple 42. Change nothing. Show me its answer.` : 'Look at this project and tell me in a few sentences what it is. Change nothing. Then ask me what I want to do first.';
  const say = `Start the Portable AI Bus in this project and connect to ${own ? 'a seat of your own' : `the seat "${me.id}"`}.${bg.length ? ` Start ${names} in the background.` : ''} In the project's folder, run: node "${S.bus}\\setup\\app\\bus-tool.js" start --root . --console ${seatOf(me)} --brains ${bg.map((i) => i.id).join(',') || 'none'}. Its answer says what comes next.`;
  const cmd = `node "${S.bus}\\scripts\\bus-up.js" --root "C:\\Projects\\My project" --console ${me.id} --brains ${bg.map((i) => i.id).join(',') || 'none'}`;
  const news = S.jobs.filter((x) => S.state[x] === 'done').map(nameOf), sign = t.filter((i) => !i.own && news.includes(i.n));
  const intro = S.look ? '<h1>How to start the bus</h1>' : `<h1>${S.basic ? 'The bus is installed' : 'Setup is finished'}</h1><p>${S.by ? 'Your assistant is finished. ' : ''}${news.length ? 'Added: ' + esc(news.join(', ')) + '.' : 'Nothing new was installed.'}</p>${sign.length ? `<h2 style="margin-top:20px">First, sign in once</h2><p style="margin-top:4px">Press the Windows key, type <code>cmd</code>, and press Enter. In Command Prompt, type ${sign.length>1?'each of these commands, one at a time':'this command'}, and press Enter: ${sign.map((i) => `<code>${i.ai}</code>`).join(', ')}. Sign in to your own account when the assistant asks.</p>` : ''}${hints() ? `<h2 style="margin:26px 0 0">Good to know</h2>${hints()}` : ''}${S.state.other ? '<h2 style="margin-top:20px">First, get your other assistant ready</h2><p style="margin-top:4px">Install it and sign in, if you haven\'t yet. It has to be able to run commands on your computer.</p>' : ''}<h2 style="margin-top:20px">How to start the bus</h2>`;
  return `${intro}<p style="margin-top:4px">You only need one of these ways. After you restart your computer, start the bus again.</p>${t.length ? '' : '<p class="warn">Add an assistant first: open this setup again and choose one. The text below uses Claude Code as an example.</p>'}
${t.length ? `<label for="me">The assistant you chat with</label><select id="me">${t.map((i) => `<option value="${i.id}" ${i === me ? 'selected' : ''}>${esc(i.n)}</option>`).join('')}</select>` : ''}${helpers(me)}<div class="way first"><h2>Tell your assistant <span class="tag">Easiest</span></h2><p>${typed ? `Open your project's folder in Windows File Explorer. Click the address bar, type <code>cmd</code> and press Enter. In Command Prompt, type <code>${me.id}</code>, press Enter and paste this:` : `Open your project's folder in ${own ? 'your assistant' : me.n} and paste this:`}</p><blockquote id="say">${esc(say)}</blockquote><p>${btn('saycopy', 'Copy', 'go')} <span id="said" role="status" class="ok"></span></p><p>When your assistant says the bus is running, paste this first small task:</p><blockquote id="first">${esc(first)}</blockquote><p>${btn('firstcopy','Copy')} <span id="saidfirst" role="status" class="ok"></span></p><p class="dim">A seat is an assistant's own place on the bus, where it gets its messages. Next time, say "Start the bus and connect to your seat. Nobody works in the background."</p></div>
<div class="way"><h2>Use the small window</h2><p>${S.icon ? 'Double-click the Portable AI Bus icon on your desktop' : 'Open Portable AI Bus in the Start menu'}, choose your project and press "Start the bus". This is optional. You never need this window if you use another way.</p></div>
${voice()}
<h2 style="margin:26px 0 0">For power users</h2>
<div class="way"><h3>VS Code</h3><p>Needs VS Code and the bus window for it. Open your project, press Ctrl+Shift+P and run these two commands. The first is only needed once for each project.</p><p><code>Portable AI Bus: Initialize Workspace</code><br><code>Portable AI Bus: Start Server</code></p><p class="dim">This doesn't start assistants in the background. Your assistant or the command below does that.</p></div>
<div class="way"><h3>Type a command</h3>${own ? '<p>Your assistant can give you the right command for its seat.</p>' : `<p>Open Command Prompt (press the Windows key, type cmd, press Enter) and type this, with your own project's folder:</p><p><code>${esc(cmd).replace(/--\w+/g, '<span style="white-space:nowrap">$&</span>')}</code></p><p class="dim">"console" is the assistant you chat with. "brains" are the ones that work in the background.</p>`}</div>${S.look ? '' : `<div class="way"><h3>Add more later</h3><p>Open Portable AI Bus in the Start menu${S.icon ? ' or use the desktop icon' : ''}.${has('comfy') && !ALL.some((i) => i.fromList && has(i.id)) ? ' ComfyUI needs at least one model before it can make anything.' : ''}</p></div>`}`;
}
function panel() {
  const t = team(), me = t.find((i) => i.id === S.me) ?? t[0], st = S.run;
  return `<p class="state ${st}" role="status"><b>${{ off: 'The bus is not running', on: 'The bus is running', pause: 'The bus is paused' }[st]}</b>${st === 'off' ? '' : ` in ${esc(S.proj)}`}</p>${S.note ? `<p class="warn" role="alert">${esc(S.note)}</p>` : ''}${st === 'off' ? (t.length ? `<div class="field"><label for="proj"><b>Your project's folder</b></label><div class="pick"><input id="proj" autocomplete="off" spellcheck="false" value="${esc(S.proj)}">${btn('browse', 'Browse…')}</div><label for="me" style="margin-top:8px"><b>The assistant you chat with</b></label><select id="me">${t.map((i) => `<option value="${i.id}" ${i === me ? 'selected' : ''}>${i.own ? 'My other assistant' : i.n}</option>`).join('')}</select></div>${helpers(me)}` : '<p>Add an assistant first. The bus needs at least one.</p>') : `<p>${st === 'on' ? `Tell ${!me || me.own ? 'your assistant' : me.n}: "Connect to the bus." Then say what you want done. You can close this window.` : 'Your assistants start nothing new. A task that is already running finishes its current step first.'}</p>`}<div class="acts" style="justify-content:flex-start">${st === 'off' ? (t.length ? btn('start', S.working || 'Start the bus', 'go', S.working) : '') : st === 'on' ? btn('pause', S.working || 'Pause the bus', '', S.working) : btn('resume', S.working || 'Continue', 'go', S.working)}${btn('more', 'Add more tools')}${btn('projects', 'Your projects')}${btn('uninst', 'Uninstall')}</div><p class="dim tip">You don't need this window. The easiest way is to tell your assistant to start the bus.</p><p>${btn('ways', 'Show all ways to start')}</p>${micHelper()}`;
}
/** Shown only for a project that has the spoken mute of joint voice. */
const micHelper = () => (S.mic?.uses && S.mic.root === S.proj ? `<div class="way"><h2>Start the microphone helper with Windows: ${S.mic.on ? 'on' : 'off'}</h2><p>You can say "mute microphone" because joint voice passes your microphone on through a virtual one. Some assistants take that one only when their voice call starts. If this is on, the helper is there from the moment you sign in to Windows, so the spoken mute works in every call.</p><p>Until you turn on joint voice, the helper only passes your microphone on during calls. It doesn't listen, record or mute.</p><p>If this is off, nothing starts with Windows. After a restart, you may have to end a voice call and start it again before "mute microphone" works in it.</p><p>${S.mic.other ? esc(S.mic.text) : S.mic.on ? btn('micoff', S.working || 'Turn it off', '', S.working) : btn('micon', S.working || 'Turn it on', '', S.working)}</p></div>` : '');
const last = (p) => p.split('\\').filter(Boolean).at(-1);
/** What this setup file can do for the bus that is installed: finish it, bring it to this version, or put its files in place again. */
const WHOLE = 'Setup ends the bus, puts every program file in place again and updates every project that uses it, with a backup of each.';
const fixer = () => {
  if (S.old || (S.half && S.inside)) return `<div class="way first"><h2>${S.half ? 'The bus needs a repair' : 'This setup file is older'}</h2><p>${S.half ? 'The last install, update or removal was cut off. Open the setup file that you downloaded and choose "Repair", or get the newest one. Your messages, goals and settings stay.' : `Version ${esc(S.installedVersion)} is installed, and this setup file is for version ${esc(S.version)}. Get the newest one for an update.`}</p><p>${link(HOMEPAGE + '/releases', 'Get the newest setup file')}</p></div>`;
  const [t, d, b] = S.half ? ['Repair the bus', `The last install, update or removal was cut off. ${WHOLE}`, 'Repair'] : S.newer ? [`Update to ${esc(S.version)}`, 'This setup file has a newer version. Setup ends the bus, then updates it and every project that uses it, with a backup of each.', 'Update'] : S.same ? ['Repair the bus', `Use this if something in the bus doesn't work. ${WHOLE}`, 'Repair'] : [];
  return t ? `<div class="way first"><h2>${t}</h2><p>${d} Your messages, goals and settings stay.</p><p>${btn('fix', b, 'go')}</p></div>` : '';
};
const STATES = { on: 'Running. ', pause: 'Paused. ' };
const HOME = {
  home: { b: () => `<h1>What do you want to do?</h1><p>${S.half ? `The Portable AI Bus in ${esc(S.bus)} isn't complete.` : `The Portable AI Bus ${esc(S.installedVersion)} is installed in ${esc(S.bus)}.`}</p>${fixer()}<div class="way"><h2>Start or pause the bus</h2><p>Opens the small window for one of your projects.</p><p>${btn('panel', 'Start or pause')}</p></div><div class="way"><h2>Add more tools</h2><p>Opens the full list again. What you already have stays as it is.</p><p>${btn('more', 'Add tools')}</p></div><div class="way"><h2>Your projects</h2><p>See which projects use the bus. Add it to a project, update it or take it out.</p><p>${btn('projects', 'Manage projects')}</p></div><div class="way"><h2>Uninstall</h2><p>Removes the bus from this computer. You choose what else goes and what stays.</p><p>${btn('uninst', 'Uninstall…')}</p></div>`, f: () => `<span class="gap"></span>${btn('close', 'Close')}` },
  projects: { b: () => { const o = S.offer; return `<h1>Your projects</h1><p>The bus works inside each project's folder. Your own files in there are never changed from this page.</p>${S.note ? `<p class="warn" role="alert">${esc(S.note)}</p>` : ''}${S.working ? `<p role="status"><b>${esc(S.working)}</b></p>` : ''}${S.loading ? `<div class="meter big" role="progressbar" aria-label="Download progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i id="bar" style="width:0"></i></div><p id="ptext">Starting…</p><p>${btn('stopload', 'Cancel')}</p>` : ''}<div class="note"><b>${o ? (o.newer ? `Version ${esc(o.version)} of the bus is available.` : 'The bus is up to date.') : 'Bus version'}</b><br>${o?.newer ? (o.ready ? 'Updating keeps your messages, goals and settings. Setup ends the bus and makes a backup first.' : 'Download the new setup file from the bus\'s GitHub page and open it.') : 'Setup looks on the bus\'s GitHub page and changes nothing until you say so.'}<p style="margin:10px 0 0">${o?.newer ? (o.ready ? btn('updall', 'Update the bus and all projects', 'go', S.working) : link(HOMEPAGE + '/releases', 'Open the page')) : btn('lookup', 'Check for updates', '', S.working)}</p></div>${!S.projects ? '<p>Looking at your projects…</p>' : S.projects.map((x, i) => `<div class="proj"><div><b>${esc(last(x.root))}</b><small>${esc(x.root)}</small><small class="${x.state === 'gone' || x.state === 'unknown' || x.current === false ? 'warn' : 'ok'}">${x.state === 'gone' ? 'This folder no longer exists' : x.state === 'none' ? 'The bus was taken out of this project' : x.state === 'unknown' ? esc(x.reason) : (STATES[x.state] ?? '') + (x.current ? 'Up to date' : 'Not up to date')}</small></div><div class="acts">${x.current === false ? btn('upd', 'Update', '', S.working, `data-i="${i}"`) : ''}${btn('rmproj', x.state === 'gone' || x.state === 'none' ? 'Take off this list' : 'Remove the bus', '', S.working, `data-i="${i}" aria-label="Remove the bus from ${esc(last(x.root))}"`)}</div></div>`).join('') || '<p>No project uses the bus yet.</p>'}<div class="field" style="margin-top:22px"><label for="newproj"><b>Add the bus to another project</b></label><div class="pick"><input id="newproj" autocomplete="off" spellcheck="false" placeholder="C:\\Projects\\My next project" value="${esc(S.next ?? '')}">${btn('browse', 'Browse…')}${btn('addproj', 'Add', '', S.working)}</div></div><p class="dim">Projects that you set up in VS Code or by command show up here once you add them. Their messages stay as they are. If the bus is running there, setup ends it first.</p>`; }, f: () => `<span class="gap"></span>${btn('home', 'Back', '', S.working)}${btn('close', 'Close', '', S.working)}` },
  uninstall: { b: () => {
    const c = (id, ticked, t, d, sz = '', off = '') => `<label class="row ${off ? 'off' : ''}" for="${esc(id)}"><input type="checkbox" id="${esc(id)}" ${ticked ? 'checked' : ''} ${off ? 'disabled' : ''}><span><b>${esc(t)}</b><small>${esc(d)}</small></span><span class="sz">${sz}</span></label>`;
    const n = S.installed ? using().length : 0, m = S.ours;
    return `<h1>${S.installed ? 'Uninstall' : 'Remove tools'}</h1><p>${S.installed ? 'Setup ends the bus first. ' : ''}Only what is ticked gets removed.</p>${S.note ? `<p class="warn" role="alert">${esc(S.note)}</p>` : ''}${S.installed ? c('u-bus', 1, 'The bus itself', 'The program, its entry in the Start menu and the desktop icon.', '', 1) : ''}${n ? c('u-data', S.rm.data, 'What the bus saved in your projects', `Messages, goals and proof in ${using().join(', ')}. Setup makes no new copy of them. Backups from earlier updates stay in your Documents folder. Leave it unticked if you may use the bus again.`) : ''}${S.installed ? c('u-shared', S.rm.shared, 'Your shared specialists', 'Roles, such as a sound checker, that you made. This can\'t be undone.') : ''}<section><h2>Tools that this setup installed</h2>${m.length ? `<p class="dim">Other programs may use them too, so nothing is ticked for you.</p>${m.map((x) => c('u-t-' + x, S.rm.tools.includes(x), nameOf(x), [BY[x]?.m ? 'Model' : BY[x]?.d, ...(S.places?.[x] ?? [])].filter(Boolean).join(' — '), gb(BY[x]?.s))).join('')}` : '<p class="dim">None.</p>'}</section><section><h2>Always stays</h2><p style="font-size:15px">Your project files and their Git history, programs you had before this setup, and your accounts with the AI companies.</p></section>`; }, f: () => `<span class="gap"></span>${S.installed ? btn('home','Back','',S.working) : btn('welcome','Back','',S.working)}${btn('douninst',S.working || (S.installed ? 'Uninstall' : 'Remove tools'),'go',S.working || !S.projects || !S.installed && !S.rm.tools.length)}` },
  done: { b: () => { const names = (l) => l.map((x) => BY[x]?.n ?? x).join(', '); return `<h1>${S.gone.busRemoved===false ? 'Tool removal finished' : 'The bus is uninstalled'}</h1><p>Removed: ${esc([...(S.gone.busRemoved===false ? [] : ['the bus']),...S.gone.gone.map(nameOf)].join(', ') || 'Nothing')}.</p>${S.gone.kept.length || Object.keys(S.gone.stays ?? {}).length ? `<p>These things stay:</p><ul>${S.gone.kept.map(x=>`<li>${esc(x)}</li>`).join('')}${Object.entries(S.gone.stays ?? {}).map(([id,dirs])=>`<li>${esc(nameOf(id))}${dirs.length ? ' in '+esc(dirs.join(' and ')) : ' (location not recorded)'}</li>`).join('')}</ul>` : ''}${S.gone.trouble.map((r) => `<p class="warn">${esc(nameOf(r.id))} is still there: ${esc(r.reason ?? 'its own uninstaller stopped.')}</p>`).join('')}${S.gone.left.length ? `<p>${S.gone.left.length} file${S.gone.left.length > 1 ? 's' : ''} in ${esc(S.goneFrom)} didn't come from this setup, so ${S.gone.left.length > 1 ? 'they stay' : 'it stays'}.</p>` : ''}<p>To use the bus again, run the setup file once more.</p>`; }, f: () => `<span class="gap"></span>${btn('close', 'Close', 'go')}` },
  update: { b: () => `<h1>${S.updated ? (S.updated.every((r) => r.ok) ? 'The bus is up to date' : 'The program is updated, but not every project') : S.note ? 'The update stopped' : 'Updating the bus'}</h1>${S.note ? `<p class="warn" role="alert">${esc(S.note)}</p><p>Your messages and settings are safe.</p>` : S.updated ? `<p>Your messages, goals and settings are as before. Start the bus again when you need it.</p>${S.updated.some(r=>r.ok&&r.backup) ? '<p>Backups include messages. If OneDrive copies your Documents folder, it copies these backups too.</p>' : ''}${S.updated.map((r) => `<div class="proj"><div><b>${esc(last(r.root))}</b><small class="${r.ok ? 'ok' : 'warn'}">${r.ok ? (r.backup ? 'Updated, with a backup in '+esc(r.backup) : 'Updated') : esc(r.reason)}</small></div></div>`).join('')}` : `<p>Setup ends the bus, makes a backup and updates each project.</p><p role="status">${esc(S.progress?.root ? last(S.progress.root) : 'Replacing the program…')}</p>`}`, f: () => `<span class="gap"></span>${S.note ? btn('again', 'Try again', 'go') : btn('close', 'Close', 'go', !S.updated)}` }
};

// ---------- drawing ----------
let shown = '';
function draw(top) {
  const key = S.view + S.step + S.page, old = $('#page'), y = !top && key === shown && old ? old.scrollTop : 0, f = document.activeElement?.id, fa = document.activeElement?.dataset?.a, cursor = document.activeElement?.selectionStart;
  shown = key;
  const wizard = S.view === 'wizard';
  document.title = 'Portable AI Bus' + (S.view === 'panel' ? '' : ' Setup');
  if (S.view === 'panel') $('#app').innerHTML = `<div class="mid"><div id="page" tabindex="-1">${panel()}</div></div>`;
  else if (wizard) $('#app').innerHTML = `<div class="mid"><ol id="route">${STEPS.map((t, i) => `<li class="${i < S.step ? 'done' : i === S.step ? 'now' : ''}" ${i === S.step ? 'aria-current="step"' : ''}>${t}</li>`).join('')}</ol><div id="page" tabindex="-1">${P[S.step]()}</div></div>${space()}<div id="foot">${foot()}</div>`;
  else $('#app').innerHTML = `<div class="mid"><div id="side">${ICON}</div><div id="page" tabindex="-1">${HOME[S.page].b()}</div></div><div id="foot">${HOME[S.page].f()}</div>`;
  $('#page').scrollTop = y;
  const e = f && document.getElementById(f) || fa && $(`#app [data-a="${fa}"]`);
  if (e && !top) { e.focus({ preventScroll: true }); if (cursor != null && e.type === 'text') e.setSelectionRange(cursor, cursor); } else if (top) $('#page').focus({ preventScroll: true });
}
function ask(h, t, yes, fn, no = 'Go back') {
  $('#dlg').innerHTML = `<h2 id="dh">${h}</h2><p style="margin-top:8px">${t}</p><div class="acts"><button id="dno">${no}</button><button id="dyes" class="go">${yes}</button></div>`;
  $('#dno').onclick = () => $('#dlg').close();
  $('#dyes').onclick = () => { const keep = $('#bk')?.checked; $('#dlg').close(); fn(keep); };
  $('#dlg').showModal();
}
const go = (view, page = 'home') => { S.view = view; S.page = page; S.note = ''; S.look = false; draw(1); };
/** One longer action with a button that says what is happening, and a plain sentence if it fails. */
async function work(label, fn) {
  if (S.working) return;
  S.working = label; S.note = ''; draw();
  try { await fn(); } catch (error) { S.note = error.message; }
  S.working = ''; draw();
}
const loadProjects = async () => { S.projects = null; draw(); const r = await call('projects').catch((e) => ({ list: [], problem: e.message })); S.projects = r.list; if (r.problem) S.note = r.problem; draw(); };
/** The projects that hold something of the bus. */
const using = () => (S.projects ?? []).filter((p) => p.state !== 'gone' && p.state !== 'none').map((p) => p.root);

// ---------- what happens ----------
async function detect() {
  S.pc = null; S.note = ''; draw();
  try {
    const [pc, catalog, list] = await Promise.all([call('detect'), call('catalog'), call('models')]);
    models = list; S.pc = pc; build(catalog); S.drive ||= roomy(); if (!drives().includes(S.drive)) S.drive = roomy();
  } catch (error) { S.note = `The check didn't work: ${error.message}`; }
  draw();
}
async function install(basic = false, notes = null) {
  if (basic) { S.licence = false; S.on = []; S.basic = true; if (!S.pc) await detect(); if (!S.pc || S.pc.oldNode) { S.step = 1; draw(1); return; } }
  const l = picks(), accepted = basic ? ['node'] : S.licence ? licensed().map(i => i.id) : []; if (l.some((i) => i.id === 'other')) S.state.other = true;
  S.jobs = l.filter((i) => !i.own).map((i) => i.id); S.state = { other: S.state.other }; S.results = null; S.notes = notes; S.progress = null; S.stopping = false; S.asst = false; S.step = 4; draw(1);
  let results = [];
  try { if (S.jobs.length) results = await call('install', { ids: S.jobs, bus: S.bus, icon: S.icon, modelDir: modelDir(), other: Boolean(S.state.other), accepted }); } catch (error) { results = S.jobs.map((id) => ({ id, status: 'failed', reason: error.message })); }
  await finish(results);
}
async function finish(results) {
  S.notes = [...(S.notes ?? []), ...results.flatMap((r) => r.notes ?? [])];
  for (const r of results) S.state[r.id] = r.status === 'installed' || r.status === 'already' ? 'done' : 'failed';
  const b = await call('begin'); S.installed = Boolean(b.state.bus); S.installedVersion = b.installed ?? ''; if (b.state.bus) S.bus = b.state.bus;
  S.pc = await call('detect').catch(() => S.pc);
  if (results.some((r) => S.state[r.id] === 'failed')) { S.results = results; draw(1); return; }
  end();
}
function end() { S.bg = []; S.results = null; S.asst = false; S.on = []; S.step = 5; draw(1); }
let timer = 0;
function follow() {
  clearInterval(timer);
  const look = async () => { if (!S.asst || S.step !== 4 || S.view !== 'wizard') { clearInterval(timer); return; } const r = await call('report').catch(() => null); if (!r) return; const before = JSON.stringify(S.report); S.report = r; if (r.finished) { clearInterval(timer); check(); } else if (JSON.stringify(r) !== before) draw(); };
  timer = setInterval(look, 2000); look();
}
async function check() {
  clearInterval(timer);
  const seen = await call('verify', S.jobs).catch((e) => S.jobs.map((id) => ({ id, status: 'failed', reason: e.message })));
  S.by = true; S.asst = false; await call('handBack');
  await finish(seen.map((r) => ({ ...r, status: r.status === 'installed' || r.status === 'already' ? 'installed' : 'failed', reason: r.reason ?? 'Your assistant didn\'t install it, or setup can\'t find it.' })));
}
const tools = () => picks().filter((i) => !i.own && !i.use && i.id !== 'bus');
const briefLicenses = (i) => {
  const rows = i.fromList ? [{name:i.n,licence:i.lic,source:i.page || i.src}] : i.acceptance || [];
  return rows.map(x=>`  License: ${x.name} — ${x.licence || 'not stated'}${x.source ? '; '+x.source : '; ask the maker for the license page'}`).join('\n');
};
const brief = () => {
  const l = tools(), uses = ['pic', 'vid', 'snd'].filter(on);
  return `Please install the tools below on this computer for me. I want to use them with the Portable AI Bus.

Before you install anything:
1. If you want to know what the bus is, read ${HOMEPAGE}. Don't install the bus itself (MIT license, ${HOMEPAGE}): the setup window is already open and adds it when you are finished. Don't open its setup program.
2. Look at how this computer is organized: the system, graphics card, free space on each drive, and which of the tools below are already here. Keep what works. Don't install a second copy.
3. Show me a short plan with the folders you will use, the space it needs, and the license of every tool and model with a link to it. Install nothing before I have said yes to them.

What I want:
${l.map((i) => `- ${i.n}${i.fromList ? ` (model for ComfyUI, from ${i.src})` : i.src ? ` (from ${i.src})` : ''}${briefLicenses(i) ? '\n'+briefLicenses(i) : ''}`).join('\n')}${on('other') ? '\n- Another assistant of my own: ask me which one, show me the provider\'s terms with a link, then help me connect it to the bus' : ''}${uses.length ? `\n- ComfyUI set up for: ${uses.map((x) => BY[x].n.toLowerCase()).join(', ')}\n${uses.map(x=>briefLicenses(BY[x])).filter(Boolean).join('\n')}` : ''}${l.some((i) => i.fromList) ? `\n\nWhere the models go: ${modelDir()}. Setup looks for them there. If I already have a models folder that ComfyUI uses, ask me before you choose another place.` : ''}

Rules:
- Use only official download pages.
- If something doesn't fit this computer, tell me why and suggest a smaller choice.
- Models change often. If a newer one fits this computer better, suggest it, but don't add any model that is not on this list without my yes.
- Don't delete or move my files, and never ask me for a password in this chat. I sign in to my accounts myself.
- After each tool, add one line to this file, so the setup window can follow along: %LOCALAPPDATA%\\Portable AI Bus\\setup-report.txt
  Write the tool's name exactly as in the list above, then installed, skipped or failed, then its folder, with | between them. A tool that was already here counts as installed. Save the file as UTF-8.
- At the end, check that each tool starts, write "finished" as the last line of that file, and tell me to go back to the setup window.`;
};
function textDialog() {
  const again = S.asst;
  // Nothing left for an assistant to do: the next page installs the bus.
  if (!again && !tools().length && !on('other')) { S.step = 3; draw(1); return; }
  const text = again ? S.text : brief();
  $('#dlg').innerHTML = `<h2 id="dh">Text for your own assistant</h2><p style="margin-top:8px">Paste this into the AI assistant on your computer. It lists what you ticked and tells the assistant to wait for your yes before it installs. After you copy it and close this text, setup shows each install and its status. Setup also saves a copy in your Documents folder.</p><textarea id="txt" readonly aria-label="Text for your assistant"></textarea><div class="acts"><span id="cp" role="status" class="ok"></span><button id="dno">Close</button><button id="dyes" class="go">Copy text</button><button id="dnext" class="go" hidden>Close and continue</button></div>`;
  $('#txt').value = text;
  const onward = async () => {
    $('#dlg').close(); if (again) return;
    S.licence = false;
    S.jobs = picks().filter((i) => !i.own && !i.use).map((i) => i.id); S.state = { other: on('other') || S.state.other }; S.report = null; S.results = null; S.text = text; S.asst = true; S.step = 4; draw(1);
    try { await call('handOver', { text, ids: S.jobs, bus: S.bus, icon: S.icon, modelDir: modelDir(), other: on('other') }); } catch (error) { ask('The copy couldn\'t be saved', esc(error.message), 'OK', () => {}, 'Close'); }
    follow();
  };
  $('#dno').onclick = () => $('#dlg').close(); $('#dnext').onclick = onward;
  $('#dyes').onclick = async () => {
    await call('copy', text); $('#cp').textContent = 'Copied';
    if (!again) { $('#dyes').className = ''; $('#dyes').textContent = 'Copy again'; $('#dno').hidden = true; $('#dnext').hidden = false; $('#dlg').oncancel = (e) => { e.preventDefault(); onward(); }; }
  };
  $('#dlg').oncancel = null; $('#dlg').showModal(); $('#txt').setSelectionRange(0, 0); $('#txt').scrollTop = 0; $('#dyes').focus();
}
async function busFolder(value) { const mine = S.bus = value.trim(), m = await call('folder', mine); if (S.bus !== mine) return; S.busMsg = m; if (S.view === 'wizard' && S.step === 0) { $('#busmsg').textContent = m; $('#foot [data-a=next]').disabled = $('#page [data-a=skip]').disabled = Boolean(m); } }
async function openPanel() {
  S.bg = []; go('panel'); if (!S.pc) await detect();
  const { list } = await call('projects').catch(() => ({ list: [] })), live = list.find((p) => p.state === 'on') ?? list.find((p) => p.state === 'pause');
  if (live) { S.proj = live.root; S.run = live.state; } else { S.run = 'off'; S.proj ||= list.find((p) => p.state === 'off')?.root ?? ''; }
  draw(); await micLook();
}
async function micLook() { const root = S.proj, r = root ? await call('microphone', root).catch(() => null) : null; if (root !== S.proj) return; S.mic = r && { ...r, root }; if (S.view === 'panel' && r?.uses) draw(); }
const micSet = (to) => work(to === 'on' ? 'Turning it on…' : 'Turning it off…', async () => { S.mic = { ...await call('microphone', S.proj, to), root: S.proj }; });
const A = {
  micon: () => micSet('on'), micoff: () => micSet('off'),
  next() { S.step++; draw(1); if (S.step === 1 && !S.pc) detect(); }, back() { S.step--; draw(1); }, recheck: detect,
  install: () => { if (S.pc?.oldNode || licensed().length && !S.licence) return; const notes = S.retryNotes; S.retryNotes = null; return install(false, notes); }, skip() { ask('Install only the bus?', 'Setup installs the bus in the folder you chose, and Node.js (free, MIT license) if it is missing. You can add everything else later.', 'Install only the bus', () => install(true)); },
  retry() { S.retryNotes = S.notes; S.on = S.results.filter((r) => S.state[r.id] === 'failed').map((r) => r.id); S.licence = false; if (S.on.includes('sky') && !has('cpp') && !on('cpp')) S.on.push('cpp'); needs(); S.step = 3; draw(1); }, goon: end,
  all() { S.licence = false; for (const i of ALL) if (!i.m && !i.own && !i.req && i.id !== 'apk' && !has(i.id) && !why(i) && !on(i.id)) S.on.push(i.id); draw(); }, none() { S.licence = false; S.on = []; draw(); },
  text: textDialog, check() { ask('Has your assistant finished?', 'Setup now looks for each tool. Anything that is missing is listed, and you can let setup install it.', 'Check now', check, 'Not yet'); },
  async back2() { clearInterval(timer); S.asst = false; await call('handBack'); S.step = 2; S.licence = false; draw(1); },
  async voicecopy() { await call('copy', $('#sayvoice').textContent); $('#saidvoice').textContent = 'Copied'; },
  async firstcopy() { await call('copy', $('#first').textContent); $('#saidfirst').textContent = 'Copied'; },
  async saycopy() { await call('copy', $('#say').textContent); $('#said').textContent = 'Copied'; },
  open: (b) => call('open', b.dataset.url), close: () => call('close'),
  x() {
    if (S.step === 4 && !S.asst) ask('Stop the install?', 'Tools that are already finished stay on your computer.', 'Stop', () => { S.stopping = true; draw(); call('stopInstall'); }, 'Keep installing');
    else ask('Close setup?', (S.installed ? 'Nothing new has been installed.' : 'Nothing has been installed.') + ' You can open setup again at any time.', 'Close', () => call('close'));
  },
  async browse() {
    const at = S.view === 'panel' ? 'proj' : S.view === 'home' ? 'next' : S.step === 0 ? 'bus' : 'dir', picked = await call('browse', at === 'bus' ? 'Folder for the bus' : at === 'dir' ? 'Folder for your models' : 'Your project\'s folder', S[at]);
    if (!picked) return;
    if (at === 'bus') { await busFolder(picked); if (S.busMsg.includes('already holds')) await busFolder(picked.replace(/\\+$/, '') + '\\Portable AI Bus'); } else S[at] = picked;
    if (at === 'dir') S.dirMsg = dirProblem(); draw();
  },
  // the small window
  panel: openPanel, ways() { S.bg = []; S.view = 'wizard'; S.step = 5; S.look = true; draw(1); },
  start() { if (!S.proj.trim()) { $('#proj').focus(); return; } const t = team(), me = t.find((i) => i.id === S.me) ?? t[0]; return work('Starting…', async () => { const r = await call('start', S.proj.trim(), seatOf(me), ticked(me).map((i) => i.id)); S.run = r.state; if (r.state === 'off') throw new Error('The bus didn\'t start.'); }); },
  pause: () => work('Pausing…', async () => { S.run = (await call('pause', S.proj)).state; }), resume: () => work('Continuing…', async () => { S.run = (await call('resume', S.proj)).state; }),
  async more() { S.view = 'wizard'; S.step = S.pc ? 2 : 1; S.on = []; S.jobs = []; S.look = false; S.note = ''; S.licence = false; draw(1); if (!S.pc) { await detect(); if (S.pc) { S.step = 2; draw(1); } } },
  // projects
  home: () => go('home'), projects() { go('home', 'projects'); loadProjects(); },
  lookup: () => work('Looking on GitHub…', async () => { S.offer = await call('look'); }),
  updall() { ask('Update the bus?', 'Setup ends the bus, makes a backup, then updates the bus and every project. Your messages, goals and settings stay.', 'Update', () => { S.loading = true; S.progress = null; return work('Downloading the new version…', async () => { try { await call('update'); } finally { S.loading = false; } }); }); }, stopload: () => call('stopInstall'),
  upd: (b) => { const { root } = S.projects[b.dataset.i]; return work(`Updating ${last(root)}…`, async () => { await call('updateProject', root); await loadProjects(); }); },
  rmproj(b) {
    const x = S.projects[b.dataset.i], drop = (keep) => work(`Removing the bus from ${last(x.root)}…`, async () => { const { notes = [] } = await call('removeProject', x.root, keep); await loadProjects(); if (notes.length) { S.note = notes.join(' '); draw(); } });
    if (x.state === 'gone' || x.state === 'none') drop(false);
    else ask(`Remove the bus from ${esc(last(x.root))}?`, 'This deletes the bus\'s messages, goals, proof and settings in this project. Your project files and Git history stay.<br><br><label class="tick" for="bk"><input type="checkbox" id="bk" checked style="width:18px;height:18px"> Save a backup of the messages first, in my Documents folder</label><br><span class="dim">If OneDrive copies your Documents folder, it copies this backup too.</span>', 'Remove the bus', drop);
  },
  addproj() { const v = (S.next ?? '').trim(); if (!v) { $('#newproj').focus(); return; } return work('Adding the bus…', async () => { await call('addProject', v); S.next = ''; await loadProjects(); }); },
  // uninstall
  async uninst() { S.rm = { data: false, shared: false, tools: [] }; go('home', 'uninstall'); if (!S.pc) await detect(); S.ours = await call('ours').catch(() => []); S.places = await call('places').catch(()=>({})); if(S.installed)await loadProjects();else{S.projects=[];draw();} },
  welcome() { S.view='wizard';S.step=0;draw(1); },
  douninst() { const R = S.rm; const roots = using(); if(!S.installed){ if(!R.tools.length)return; return ask('Remove these tools?',esc(R.tools.map(nameOf).join(', '))+' will be removed only where setup has records. Project data, backups and shared specialists stay.','Remove tools',()=>work('Removing tools.',async()=>{S.gone=await call('removeTools',R.tools);S.ours=Object.keys(S.gone.stays??{});S.page='done';})); } ask('Uninstall the bus?', R.data ? `What the bus saved in ${roots.join(', ')} is deleted from those projects, with no new copy. Backups from earlier updates stay; the last page shows their folder.${R.shared ? ' Your shared specialists too.' : ''}` : R.shared ? 'Your shared specialists are deleted for good.' : 'What the bus saved in your projects stays, so you can carry on if you install it again.', 'Uninstall', () => { S.goneFrom = S.bus; return work('Uninstalling…', async () => { try { S.gone = await call('uninstall', { ...R, roots }); } catch (e) { await loadProjects(); throw e; } S.installed = false; S.ours=Object.keys(S.gone.stays??{}); S.page = 'done'; }); }); },
  fix() { go('home', 'update'); update(); }, async again() { S.note = ''; draw(); update(); }
};
async function update() { S.updated = null; S.note = ''; draw(1); try { S.updated = await call('applyUpdate'); } catch (error) { S.note = error.message; } draw(1); }

document.addEventListener('click', (e) => { const b = e.target.closest('#app [data-a]'); if (b && !b.disabled) Promise.resolve(A[b.dataset.a](b)).catch((error) => ask('That didn\'t work', esc(error.message), 'OK', () => {}, 'Close')); });
document.addEventListener('change', (e) => {
  const { id, checked, value, dataset } = e.target;
  if (dataset.t) { toggle(dataset.t); draw(); } else if (dataset.b) { const t = team(), me = t.find((i) => i.id === S.me) ?? t[0] ?? BY.claude; S.bg = ticked(me).map((i) => i.id).filter((x) => x !== dataset.b); if (checked && S.bg.length < 2 && spare(me).some((i) => i.id === dataset.b)) S.bg.push(dataset.b); draw(); } else if (id === 'icon') S.icon = checked; else if (id === 'lic') { S.licence = checked; draw(); } else if (id === 'me') { S.me = value; S.bg = []; draw(); }
  else if (id === 'drv') { S.licence = false; S.own = value === 'own'; if (!S.own) S.drive = value; S.dirMsg = ''; draw(); if (S.own) $('#dir').focus(); }
  else if (id === 'u-data' || id === 'u-shared') S.rm[id.slice(2)] = checked; else if (id.startsWith('u-t-')) { const x = id.slice(4); S.rm.tools = S.rm.tools.filter((y) => y !== x); if (checked) S.rm.tools.push(x); draw(); }
});
document.addEventListener('input', (e) => {
  const { id, value } = e.target;
  if (id === 'busdir') busFolder(value); else if (id === 'proj') S.proj = value; else if (id === 'newproj') S.next = value;
  else if (id === 'dir') { S.dir = value; S.dirMsg = dirProblem(); $('#dirmsg').textContent = S.dirMsg || block(); $('#foot [data-a=install]').disabled = Boolean(S.dirMsg || block() || (licensed().length && !S.licence)); }
});
window.setup.on((p) => {
  if (p.closing) { ask('Setup is still working', `Please wait until it is finished${S.loading ? ', or press Cancel first' : S.view === 'wizard' && S.step === 4 && !S.asst ? ', or press Stop first' : ''}. Closing now could leave something half done.`, 'OK', () => {}, 'Go back'); return; }
  if (S.progress?.id !== p.id || S.progress?.phase !== p.phase) { S.since = Date.now(); clearTimeout(slow); slow = setTimeout(() => { if ($('#bar')) paint(); }, 60500); }
  S.progress = p;
  if (S.view === 'wizard' && S.step === 4 && S.jobs.includes(p.id)) { for (const x of S.jobs) if (S.state[x] === 'now' && x !== p.id) S.state[x] = 'done'; S.state[p.id] = ['installed', 'already', 'done'].includes(p.phase) ? 'done' : ['failed', 'skipped'].includes(p.phase) ? 'failed' : 'now'; }
  if ($('#bar')) paint(); else if (S.page === 'update' && p.root && !$('#dlg').open) draw();
});
(async () => {
  const b = await call('begin');
  Object.assign(S, { suggestion: b.suggestion, installed: Boolean(b.installed), installedVersion: b.installed ?? '', version: b.version, newer: b.newer, half: b.half, inside: b.inside, old: b.old, same: b.same, bus: b.state.bus || b.suggestion, icon: b.installed ? b.state.icon : true, me: b.state.me === 'helper' ? 'other' : b.state.me });
  S.state.other = b.state.other;
  if (b.state.waiting && !['uninstall', 'update', 'panel'].includes(b.view)) {
    // The user's assistant may still be at work, so setup goes on where it stopped.
    const w = b.state.waiting; Object.assign(S, { bus: w.bus, icon: w.icon, jobs: w.ids, text: w.text, asst: true, step: 4 }); draw(1); await detect(); S.asst = true; draw(); follow(); return;
  }
  if (b.view === 'update') { go('home', 'update'); update(); return; }
  if (b.view === 'panel') { openPanel(); return; }
  if (b.view === 'uninstall') { A.uninst(); return; }
  if (b.view === 'home') { go('home'); detect(); return; }
  S.ours = await call('ours').catch(()=>[]); draw(1); await busFolder(S.bus); detect();
})();
}
