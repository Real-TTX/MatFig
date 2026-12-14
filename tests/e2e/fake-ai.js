#!/usr/bin/env node
// A fake OpenAI-compatible AI for the end-to-end tests of MatFig: never a real key, never a real provider.
//
//   node tests/e2e/fake-ai.js [port]          (default 7097; FAKE_AI_PORT works too)
//   profile address in MatFig: http://localhost:<port>/v1   (from a container: http://host.docker.internal:<port>/v1), any key
//
// It answers like the design assistant expects, by the situation the app sends (Services/Ai/DesignAssistant.cs: "Action: …"):
//   generate   → one new screen: a frame with a header text and two buttons (instances of the file's button components when there are any)
//   fromImage  → a few rects and texts of a screen the size of the picture (a phone screenshot of 3x is divided by 3)
//   edit       → changes on the selected ids (or the page): texts translated/upper-cased, corners rounder, the brand colour – by the words of the request
//   test       → {"message": …} (the Test button of a profile)
// Words in the request: "slowly" waits 4 s (to see the progress and Stop), "fail" answers HTTP 500, "garbage" answers text without JSON (the nudges),
// "empty" answers an empty text (an error), "truncate" half an answer cut at the length cap, "novision" refuses an attached picture (HTTP 400, like a model without
// vision: the app asks again without it and must not store what comes back). GET /_requests lists what came in (the action, whether a picture was attached, the model)
// for the tests; DELETE /_requests empties the list.
'use strict';
const http = require('node:http');

const port = Number(process.argv[2] || process.env.FAKE_AI_PORT || 7097);
const requests = [];

const MODELS = [
  { id: 'fake-design', name: 'Fake design model' },
  { id: 'fake-vision', name: 'Fake vision model' },
  { id: 'fake-free:free', name: 'Fake free model', pricing: { prompt: '0', completion: '0' } },
];

// ---- reading the situation ------------------------------------------------------------------------------------------------

function textOf(content) {
  if (typeof content === 'string') { return content; }
  if (Array.isArray(content)) { return content.filter(p => p?.type === 'text').map(p => p.text ?? '').join('\n'); }
  return '';
}

function hasImage(messages) {
  return messages.some(m => Array.isArray(m.content) && m.content.some(p => p?.type === 'image_url'));
}

function situationOf(messages) {
  const user = [...messages].reverse().find(m => m.role === 'user' && textOf(m.content).includes('## Situation'));
  return user ? textOf(user.content) : textOf(messages.at(-1)?.content);
}

function actionOf(situation, system) {
  const m = /^Action: (\w+)/m.exec(situation);
  if (m) { return m[1]; }
  if (/You test a connection/.test(system)) { return 'test'; }
  return 'unknown';
}

function requestOf(situation) {
  const at = situation.lastIndexOf('The request of the person:\n');
  return at >= 0 ? situation.slice(at + 'The request of the person:\n'.length).trim() : '';
}

function colourStyles(situation) {
  const list = [];
  for (const m of situation.matchAll(/^- (\S+) "([^"]*)": (#[0-9a-fA-F]{6})/gm)) { list.push({ id: m[1], name: m[2], color: m[3].toLowerCase() }); }
  return list;
}

function textStyles(situation) {
  const list = [];
  for (const m of situation.matchAll(/^- (\S+) "([^"]*)": (\{.*\})$/gm)) {
    try {
      const text = JSON.parse(m[3]);
      if (text && typeof text === 'object' && !Array.isArray(text) && ('fontSize' in text || 'fontFamily' in text)) { list.push({ id: m[1], name: m[2], text }); }
    } catch { /* not a text style */ }
  }
  return list;
}

function components(situation) {
  const list = [];
  const start = situation.indexOf('\nComponents (');
  if (start < 0) { return list; }
  const lines = [];
  for (const line of situation.slice(start + 1).split('\n').slice(1)) {
    if (!line.startsWith('- ')) { break; }
    lines.push(line);
  }
  for (const m of lines.join('\n').matchAll(/^- (\S+) "([^"]*)" ([\d.]+) x ([\d.]+)(.*)$/gm)) {
    const rest = m[5];
    const label = /layers: (\S+) \(text "/.exec(rest);
    list.push({ id: m[1], name: m[2], width: Number(m[3]), height: Number(m[4]), label: label?.[1] ?? null });
  }
  return list;
}

/** The JSON array that follows a line of the situation ("The selected layers (JSON…):" / "Its layers (JSON):"). */
function jsonAfter(situation, marker) {
  const at = situation.indexOf(marker);
  if (at < 0) { return []; }
  const line = situation.slice(at).split('\n')[1] ?? '[]';
  try { return JSON.parse(line); } catch { return []; }
}

const pick = (list, re) => list.find(x => re.test(x.name)) ?? null;

function title(request, fallback) {
  const words = request.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) { return fallback; }
  const known = /login|sign.?in|anmeld/i.test(request) ? 'Welcome back' : /setting|einstellung/i.test(request) ? 'Settings' : /profil/i.test(request) ? 'Profile'
    : /onboard/i.test(request) ? 'Get started' : /dashboard/i.test(request) ? 'Overview' : /pric|preis/i.test(request) ? 'Plans' : null;
  return known ?? words.slice(0, 3).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

// ---- the answers ----------------------------------------------------------------------------------------------------------

function button(id, name, label, y, comp, fill, primary) {
  if (comp) {
    const node = { id, type: 'instance', name, x: 24, y, width: comp.width || 345, height: comp.height || 52, componentId: comp.id };
    if (comp.label) { node.overrides = { [comp.label]: { characters: label } }; }
    return node;
  }
  return {
    id, type: 'frame', name, x: 24, y, width: 345, height: 52, cornerRadius: 14,
    fills: [{ type: 'solid', color: primary ? fill : '#ffffff' }], strokes: primary ? [] : [{ type: 'solid', color: '#d0cde0' }], strokeWidth: primary ? 0 : 1.5,
    layout: { mode: 'horizontal', gap: 8, padding: [14, 24, 14, 24], align: 'center', crossAlign: 'center' },
    children: [{ id: `${id}_label`, type: 'text', name: 'Label', x: 24, y: 14, width: 297, height: 24, characters: label,
      text: { fontFamily: 'Inter', fontSize: 16, fontWeight: 600, lineHeight: 24, align: 'center' }, fills: [{ type: 'solid', color: primary ? '#ffffff' : '#1d1640' }],
      sizing: { horizontal: 'fill', vertical: 'hug' } }],
  };
}

function generate(situation) {
  const request = requestOf(situation);
  const colours = colourStyles(situation);
  const texts = textStyles(situation);
  const comps = components(situation);
  const brand = pick(colours, /primary|brand/i) ?? colours[0] ?? { id: null, color: '#8f3fbf' };
  const canvas = pick(colours, /canvas|surface|background/i);
  const heading = pick(texts, /display|title|heading|h1/i);
  const body = pick(texts, /body|regular|paragraph/i);
  const name = title(request, 'New screen');
  const primary = pick(comps, /primary/i);
  const secondary = pick(comps, /secondary/i);
  const header = {
    id: 'ai_title', type: 'text', name: 'Title', x: 24, y: 120, width: 345, height: 36, characters: name, autoResize: 'height',
    text: heading?.text ?? { fontFamily: 'Inter', fontSize: 30, fontWeight: 700, lineHeight: 36 }, fills: [{ type: 'solid', color: '#1d1640' }],
  };
  if (heading) { header.textStyleId = heading.id; }
  const lead = {
    id: 'ai_lead', type: 'text', name: 'Lead', x: 24, y: 168, width: 345, height: 48, characters: `A screen for: ${request || name}`.slice(0, 120), autoResize: 'height',
    text: body?.text ?? { fontFamily: 'Inter', fontSize: 16, fontWeight: 400, lineHeight: 24 }, fills: [{ type: 'solid', color: '#6b6585' }],
  };
  if (body) { lead.textStyleId = body.id; }
  const frame = {
    id: 'ai_screen', type: 'frame', name, x: 0, y: 0, width: 393, height: 852, clipContent: true,
    fills: [{ type: 'solid', color: canvas?.color ?? '#ffffff' }],
    children: [header, lead, button('ai_primary', 'Primary action', 'Continue', 700, primary, brand.color, true), button('ai_secondary', 'Secondary action', 'Not now', 768, secondary, brand.color, false)],
  };
  if (canvas) { frame.fillStyleId = canvas.id; }
  return { message: `Here is "${name}": a title, a short lead and two buttons with the styles of your file.`, nodes: [frame] };
}

function fromImage(situation) {
  const size = /\("[^"]*", (\d+) x (\d+) px\)/.exec(situation);
  let [w, h] = size ? [Number(size[1]), Number(size[2])] : [390, 844];
  if (w > 1000 && h > w) { w = Math.round(w / 3); h = Math.round(h / 3); }
  const brand = pick(colourStyles(situation), /primary|brand/i);
  return {
    message: 'I rebuilt the picture as a screen with a header, a title, an image area and a button.',
    nodes: [{
      id: 'pic_screen', type: 'frame', name: 'Screen from picture', x: 0, y: 0, width: w, height: h, fills: [{ type: 'solid', color: '#ffffff' }], children: [
        { id: 'pic_header', type: 'rect', name: 'Header', x: 0, y: 0, width: w, height: 96, fills: [{ type: 'solid', color: brand?.color ?? '#8f3fbf' }] },
        { id: 'pic_title', type: 'text', name: 'Title', x: 24, y: 120, width: w - 48, height: 32, characters: 'Hello again', autoResize: 'height', text: { fontFamily: 'Inter', fontSize: 26, fontWeight: 700 }, fills: [{ type: 'solid', color: '#1d1640' }] },
        { id: 'pic_image', type: 'rect', name: 'Image', x: 24, y: 176, width: w - 48, height: Math.round((w - 48) * 0.6), cornerRadius: 16, fills: [{ type: 'solid', color: '#e9e6f3' }] },
        { id: 'pic_button', type: 'rect', name: 'Button', x: 24, y: h - 100, width: w - 48, height: 52, cornerRadius: 14, fills: [{ type: 'solid', color: brand?.color ?? '#8f3fbf' }] },
        { id: 'pic_button_label', type: 'text', name: 'Button label', x: 24, y: h - 86, width: w - 48, height: 24, characters: 'Continue', text: { fontFamily: 'Inter', fontSize: 16, fontWeight: 600, align: 'center' }, fills: [{ type: 'solid', color: '#ffffff' }] },
      ],
    }],
  };
}

const GERMAN = new Map(Object.entries({
  'welcome back': 'Willkommen zurück', 'sign in': 'Anmelden', 'continue': 'Weiter', 'email': 'E-Mail', 'password': 'Passwort', 'forgot password?': 'Passwort vergessen?',
  'create an account': 'Konto erstellen', 'settings': 'Einstellungen', 'not now': 'Nicht jetzt', 'or': 'oder', 'today': 'Heute', 'see all': 'Alle ansehen',
}));

function translate(text) {
  return GERMAN.get(text.trim().toLowerCase()) ?? `${text} (DE)`;
}

function edit(situation) {
  const request = requestOf(situation).toLowerCase();
  const selected = situation.includes('Selected ids:');
  const roots = jsonAfter(situation, selected ? 'The selected layers (JSON' : 'Its layers (JSON');
  const colours = colourStyles(situation);
  const brand = pick(colours, /primary|brand/i);
  const wantsGerman = /german|deutsch/.test(request);
  const wantsUpper = /upper|groß/.test(request);
  const wantsRound = /round|rund/.test(request);
  const wantsColour = /colou?r|farbe|brand|marke/.test(request);
  const changes = [];
  const add = [];
  const visit = (node, depth) => {
    if (!node || changes.length >= 40) { return; }
    if (node.type === 'text' && (wantsGerman || wantsUpper)) {
      changes.push({ id: node.id, set: { characters: wantsGerman ? translate(node.characters ?? '') : String(node.characters ?? '').toUpperCase() } });
    }
    if (['frame', 'rect', 'instance', 'component'].includes(node.type) && wantsRound && depth <= 2) { changes.push({ id: node.id, set: { cornerRadius: 24 } }); }
    if (['frame', 'rect', 'component'].includes(node.type) && wantsColour && brand && depth <= 1) {
      changes.push({ id: node.id, set: { fills: [{ type: 'solid', color: brand.color }], fillStyleId: brand.id } });
    }
    for (const shown of node.shows ?? []) {
      if (shown.type === 'text' && (wantsGerman || wantsUpper)) {
        changes.push({ id: shown.id, set: { characters: wantsGerman ? translate(shown.characters ?? '') : String(shown.characters ?? '').toUpperCase() } });
      }
    }
    for (const child of node.children ?? []) { visit(child, depth + 1); }
  };
  for (const root of roots) { visit(root, 0); }
  if (!changes.length && roots.length) {
    // nothing the words name: the first selected layer gets a visible, harmless change
    const root = roots[0];
    changes.push(root.type === 'text' ? { id: root.id, set: { characters: String(root.characters ?? '').toUpperCase() } } : { id: root.id, set: { opacity: 0.9, cornerRadius: 12 } });
  }
  if (/badge|label hinzu|add a label/.test(request) && roots[0] && ['frame', 'component', 'group'].includes(roots[0].type)) {
    add.push({ parentId: roots[0].id, node: { id: 'ai_badge', type: 'text', name: 'Badge', x: 16, y: 16, width: 80, height: 20, characters: 'NEW', text: { fontFamily: 'Inter', fontSize: 12, fontWeight: 700 }, fills: [{ type: 'solid', color: brand?.color ?? '#8f3fbf' }] } });
  }
  return { message: `I changed ${changes.length + add.length} ${changes.length + add.length === 1 ? 'layer' : 'layers'} as you asked.`, changes, add, remove: [] };
}

function answerFor(messages) {
  const system = textOf(messages.find(m => m.role === 'system')?.content);
  const situation = situationOf(messages);
  const action = actionOf(situation, system);
  const request = requestOf(situation);
  let answer;
  switch (action) {
    case 'generate': answer = generate(situation); break;
    case 'fromImage': answer = fromImage(situation); break;
    case 'edit': answer = edit(situation); break;
    default: answer = { message: 'The fake AI can be reached.' };
  }
  return { action, request, answer, situation };
}

// ---- the server -----------------------------------------------------------------------------------------------------------

function send(res, status, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', ...headers });
  res.end(text);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) { chunks.push(chunk); }
  return Buffer.concat(chunks).toString('utf8');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    const path = url.pathname.replace(/\/+$/, '');
    if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
      send(res, 200, { object: 'list', data: MODELS.map(m => ({ object: 'model', owned_by: 'fake', ...m })) });
      return;
    }
    if (req.method === 'GET' && path === '/_requests') { send(res, 200, { requests: requests.slice(-50) }); return; }
    if (req.method === 'DELETE' && path === '/_requests') { requests.length = 0; send(res, 200, { ok: true }); return; }
    if (req.method !== 'POST' || !(path === '/v1/chat/completions' || path === '/chat/completions')) { send(res, 404, { error: { message: 'not found' } }); return; }

    let payload;
    try { payload = JSON.parse(await readBody(req)); } catch { send(res, 400, { error: { message: 'invalid JSON' } }); return; }
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const { action, request, answer } = answerFor(messages);
    requests.push({ at: new Date().toISOString(), model: payload.model, action, request, image: hasImage(messages), messages: messages.length, chars: JSON.stringify(messages).length });
    if (requests.length > 200) { requests.splice(0, requests.length - 200); }

    if (/\bslowly\b|\blangsam\b/i.test(request)) { await new Promise(r => setTimeout(r, 4000)); }
    if (/\bfail\b/i.test(request)) { send(res, 500, { error: { message: 'The fake AI failed on purpose.' } }); return; }
    if (/\bnovision\b/i.test(request) && hasImage(messages)) { send(res, 400, { error: { message: 'Image input is not supported by this model.' } }); return; }
    const nudged = messages.filter(m => m.role === 'assistant').length > 0;
    let content = JSON.stringify(answer);
    if (/\bgarbage\b/i.test(request) && !nudged) { content = 'Sure! Here is my idea for the screen, described in words only.'; }
    if (/\bempty\b/i.test(request)) { content = ''; }
    const finish = /\btruncate\b/i.test(request) ? 'length' : 'stop';
    if (finish === 'length') { content = content.slice(0, Math.floor(content.length / 2)); }
    const usage = { prompt_tokens: Math.ceil(JSON.stringify(messages).length / 4), completion_tokens: Math.ceil(content.length / 4) };

    if (payload.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      for (let i = 0; i < content.length; i += 400) {
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: content.slice(i, i + 400) } }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }

    send(res, 200, {
      id: `chatcmpl-fake-${Date.now()}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: payload.model || 'fake-design',
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }],
      usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
    });
  } catch (err) {
    send(res, 500, { error: { message: String(err?.message || err) } });
  }
});

server.listen(port, () => { console.log(`fake-ai listening on http://localhost:${port}/v1`); });
for (const signal of ['SIGINT', 'SIGTERM']) { process.on(signal, () => server.close(() => process.exit(0))); }
