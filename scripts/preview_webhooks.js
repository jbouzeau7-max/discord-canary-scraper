#!/usr/bin/env node
'use strict';
/**
 * Aperçu visuel des messages Discord (Components V2) sans rien envoyer.
 *
 * Usage :
 *   WEBHOOK_CAPTURE_FILE=/tmp/cap.jsonl node src/news.js   # ou un test
 *   node scripts/preview_webhooks.js /tmp/cap.jsonl /tmp/apercu.html
 *
 * Entrée : JSONL { url, label, body } (journal écrit par src/lib/webhook.js
 * quand WEBHOOK_CAPTURE_FILE est défini). Sortie : une page HTML au thème
 * sombre de Discord (conteneurs, titres, sous-textes, blocs de code diff,
 * galeries, sections avec vignette, boutons, horodatages <t:…>).
 * Rendu approximatif : sert à juger la hiérarchie et la lisibilité.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FR_DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Paris' });
function discordTimestamp(sec, style, now) {
  const d = new Date(Number(sec) * 1000);
  if (style === 'R') {
    const diff = Math.round((d.getTime() - now) / 1000);
    const abs = Math.abs(diff);
    const unit = abs < 60 ? [abs, 'seconde'] : abs < 3600 ? [Math.round(abs / 60), 'minute'] : abs < 86400 ? [Math.round(abs / 3600), 'heure'] : [Math.round(abs / 86400), 'jour'];
    const txt = `${unit[0]} ${unit[1]}${unit[0] > 1 ? 's' : ''}`;
    return diff <= 0 ? `il y a ${txt}` : `dans ${txt}`;
  }
  if (style === 'd') return d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' });
  if (style === 't') return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
  if (style === 'T') return d.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris' });
  if (style === 'D') return d.toLocaleDateString('fr-FR', { dateStyle: 'long', timeZone: 'Europe/Paris' });
  if (style === 'F') return d.toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Europe/Paris' });
  return FR_DATE.format(d);
}

/** URL cliquable seulement en http(s) : jamais de javascript: dans la page. */
function safeHref(url) {
  return /^https?:\/\//i.test(String(url || '')) ? esc(url) : '#';
}

/**
 * Markdown Discord (sous-ensemble) → HTML, sur du texte déjà échappé.
 * Code, horodatages, mentions et liens sont mis de côté avant l'emphase :
 * un « _ » ou un « * » dans une URL ne doit pas devenir de l'italique.
 */
function inline(raw, ctx) {
  const stash = [];
  const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;
  let s = esc(raw);
  s = s.replace(/`([^`\n]+)`/g, (_m, c) => keep(`<code>${c}</code>`));
  s = s
    .replace(/&lt;t:(-?\d+)(?::([tTdDfFR]))?&gt;/g, (_m, sec, st) => keep(`<span class="ts">${esc(discordTimestamp(sec, st || 'f', ctx.now))}</span>`))
    .replace(/&lt;@&amp;(\d+)&gt;/g, () => keep('<span class="mention">@rôle</span>'))
    .replace(/&lt;@!?(\d+)&gt;/g, () => keep('<span class="mention">@membre</span>'))
    .replace(/&lt;a?:(\w+):\d+&gt;/g, ':$1:')
    .replace(/\[([^\]]+)\]\((?:&lt;)?(https?:\/\/[^\s)]+?)(?:&gt;)?\)/g, (_m, text, url) => keep(`<a href="${url}">`) + text + keep('</a>'))
    .replace(/&lt;(https?:\/\/[^\s]+?)&gt;/g, (_m, url) => keep(`<a href="${url}">${url}</a>`))
    .replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (_m, pre, url) => pre + keep(`<a href="${url}">${url}</a>`));
  s = s
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<b><i>$1</i></b>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/__([^_]+)__/g, '<u>$1</u>')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>')
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/\|\|([^|]+)\|\|/g, '<span class="spoiler">$1</span>');
  // Restitution (un lien peut contenir du code mis de côté : plusieurs passes).
  for (let prev = null; prev !== s;) {
    prev = s;
    s = s.replace(/\u0000(\d+)\u0000/g, (_m, i) => stash[Number(i)]);
  }
  return s;
}

function markdown(text, ctx) {
  const out = [];
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^```(\w*)\s*$/) || line.match(/^```(\w*)(.*)$/);
    if (fence) {
      const lang = fence[1] || '';
      const body = [];
      if (fence[2] && fence[2].replace(/```$/, '').trim()) body.push(fence[2].replace(/```$/, ''));
      if (!/```\s*$/.test(line.slice(3)) || line.trim() === '```' || line.trim() === '```' + lang) {
        for (i++; i < lines.length && !/^```\s*$/.test(lines[i]) && !/```\s*$/.test(lines[i]); i++) body.push(lines[i]);
        if (i < lines.length && /```\s*$/.test(lines[i]) && !/^```\s*$/.test(lines[i])) body.push(lines[i].replace(/```\s*$/, ''));
      }
      const rows = body.map((l) => {
        const cls = lang === 'diff' ? (l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('!') ? 'chg' : '') : '';
        return `<span class="${cls}">${esc(l) || ' '}</span>`;
      });
      out.push(`<pre class="code ${esc(lang)}">${rows.join('\n')}</pre>`);
      continue;
    }
    let m;
    if ((m = line.match(/^(#{1,3}) (.*)$/))) out.push(`<div class="h${m[1].length}">${inline(m[2], ctx)}</div>`);
    else if ((m = line.match(/^-# (.*)$/))) out.push(`<div class="sub">${inline(m[1], ctx)}</div>`);
    else if ((m = line.match(/^>>> ?(.*)$/))) out.push(`<blockquote>${inline(m[1], ctx)}</blockquote>`);
    else if ((m = line.match(/^> ?(.*)$/))) out.push(`<blockquote>${inline(m[1], ctx)}</blockquote>`);
    else if ((m = line.match(/^(\s*)[-*] (.*)$/))) out.push(`<div class="li" style="margin-left:${m[1].length * 8 + 4}px">•&nbsp; ${inline(m[2], ctx)}</div>`);
    else if ((m = line.match(/^(\s*)(\d+)\. (.*)$/))) out.push(`<div class="li" style="margin-left:${m[1].length * 8 + 4}px">${m[2]}.&nbsp; ${inline(m[3], ctx)}</div>`);
    else if (!line.trim()) out.push('<div class="gap"></div>');
    else out.push(`<div>${inline(line, ctx)}</div>`);
  }
  return out.join('');
}

function localAsset(url) {
  const m = String(url || '').match(/\/main\/(assets\/[^?#]+|media\/[^?#]+)/);
  if (m && fs.existsSync(path.join(ROOT, m[1]))) return 'file://' + path.join(ROOT, m[1]);
  return url;
}

function media(url, cls) {
  const src = localAsset(url);
  let host = '';
  try { host = new URL(url).host; } catch { /* attachment:// etc. */ }
  return `<div class="${cls}"><img src="${esc(src)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ph',textContent:'image · ${esc(host)}'}))"></div>`;
}

function component(c, ctx) {
  if (!c || typeof c !== 'object') return '';
  switch (c.type) {
    case 17: {
      const accent = typeof c.accent_color === 'number' ? '#' + c.accent_color.toString(16).padStart(6, '0') : 'transparent';
      return `<div class="container" style="border-left-color:${accent}">${(c.components || []).map((x) => component(x, ctx)).join('')}</div>`;
    }
    case 10:
      return `<div class="text">${markdown(c.content, ctx)}</div>`;
    case 14:
      return `<div class="sep ${c.divider === false ? 'nodiv' : ''} ${c.spacing === 2 ? 'big' : ''}"></div>`;
    case 12:
      return `<div class="gallery n${Math.min(4, (c.items || []).length)}">${(c.items || []).map((it) => media(it.media && it.media.url, 'gitem')).join('')}</div>`;
    case 9: {
      const acc = c.accessory || {};
      const right = acc.type === 11 ? media(acc.media && acc.media.url, 'thumb') : acc.type === 2 ? `<div class="acc">${component(acc, ctx)}</div>` : '';
      return `<div class="section"><div class="stext">${(c.components || []).map((x) => component(x, ctx)).join('')}</div>${right}</div>`;
    }
    case 11:
      return media(c.media && c.media.url, 'thumb');
    case 1:
      return `<div class="row">${(c.components || []).map((x) => component(x, ctx)).join('')}</div>`;
    case 2: {
      const style = { 1: 'primary', 2: 'secondary', 3: 'success', 4: 'danger', 5: 'link' }[c.style] || 'secondary';
      return `<a class="btn ${style}" href="${safeHref(c.url)}">${esc(c.label || '')}${c.style === 5 ? ' <span class="ext">↗</span>' : ''}</a>`;
    }
    default:
      return `<div class="unk">composant ${esc(c.type)}</div>`;
  }
}

function message(entry, ctx) {
  const b = entry.body || {};
  const name = b.username || 'Webhook';
  const avatar = b.avatar_url ? localAsset(b.avatar_url) : '';
  const comps = Array.isArray(b.components) ? b.components.map((x) => component(x, ctx)).join('') : '';
  const content = b.content ? `<div class="text">${markdown(b.content, ctx)}</div>` : '';
  const embeds = Array.isArray(b.embeds) && b.embeds.length ? `<div class="unk">${b.embeds.length} embed(s) legacy</div>` : '';
  return `<article class="msg">
  <div class="av">${avatar ? `<img src="${esc(avatar)}" alt="">` : esc(name[0] || '?')}</div>
  <div class="body">
    <div class="meta"><span class="name">${esc(name)}</span><span class="app">APP</span><span class="time">Aujourd’hui à 14:39</span>${entry.title ? `<span class="tag">${esc(entry.title)}</span>` : ''}</div>
    ${content}${comps}${embeds}
  </div>
</article>`;
}

const CSS = `
:root{--bg:#313338;--panel:#2b2d31;--text:#dbdee1;--muted:#949ba4;--head:#f2f3f5;--link:#00a8fc;--code:#1e1f22;--sep:#3f4147}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.375 "gg sans","Noto Sans",Whitney,"Helvetica Neue",Helvetica,Arial,sans-serif}
.wrap{max-width:860px;margin:0 auto;padding:12px 0 40px}
h1.page{font-size:14px;color:var(--muted);font-weight:600;padding:0 16px;margin:8px 0 4px;text-transform:uppercase;letter-spacing:.02em}
.msg{display:flex;gap:16px;padding:8px 16px 10px;margin-top:10px}.msg:hover{background:#2e3035}
.av{flex:0 0 40px;height:40px;border-radius:50%;background:#5865f2;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;overflow:hidden}.av img{width:40px;height:40px;object-fit:cover}
.body{min-width:0;flex:1}.meta{display:flex;align-items:center;gap:6px;margin-bottom:4px;flex-wrap:wrap}.name{color:var(--head);font-weight:500}
.app{background:#5865f2;color:#fff;font-size:10px;font-weight:600;padding:1px 4px;border-radius:3px;line-height:15px}.time{color:var(--muted);font-size:12px;margin-left:2px}
.tag{margin-left:auto;font-size:11px;color:#80848e;font-family:monospace}
.container{background:var(--panel);border:1px solid #3a3c42;border-left:4px solid transparent;border-radius:8px;padding:16px;max-width:600px;display:flex;flex-direction:column;gap:8px;margin-top:4px}
.text{overflow-wrap:anywhere}.text .h1{font-size:24px;font-weight:700;color:var(--head);line-height:1.25;margin:2px 0}.text .h2{font-size:20px;font-weight:700;color:var(--head);line-height:1.25;margin:2px 0}.text .h3{font-size:16px;font-weight:700;color:var(--head);margin:2px 0}
.sub{font-size:13px;color:var(--muted);line-height:1.3}.sub a{color:var(--link)}
.gap{height:6px}.li{padding-left:2px}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
code{background:var(--code);border-radius:4px;padding:1px 4px;font:13.5px/1.3 Consolas,"Andale Mono",monospace}
pre.code{background:var(--code);border:1px solid #232428;border-radius:4px;padding:8px 10px;margin:4px 0;font:13.5px/1.35 Consolas,"Andale Mono",monospace;white-space:pre-wrap;overflow-wrap:anywhere;color:#dbdee1}
pre.code .add{color:#7ec699}pre.code .del{color:#f38b8b}pre.code .chg{color:#e8b84d}
blockquote{margin:0;border-left:4px solid #4e5058;padding-left:10px}
.sep{height:1px;background:var(--sep);margin:4px 0}.sep.big{margin:10px 0}.sep.nodiv{background:none;height:0}
.gallery{display:grid;gap:4px;grid-template-columns:1fr 1fr;border-radius:8px;overflow:hidden}.gallery.n1{grid-template-columns:1fr}
.gitem img{width:100%;max-height:320px;object-fit:cover;display:block}.ph{display:flex;align-items:center;justify-content:center;min-height:120px;background:#1e1f22;color:#80848e;font-size:12px}
.section{display:flex;gap:12px;align-items:flex-start}.stext{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.thumb{flex:0 0 85px;width:85px;height:85px;border-radius:8px;overflow:hidden;background:#1e1f22}.thumb img{width:85px;height:85px;object-fit:cover}.thumb .ph{min-height:85px}
.row{display:flex;gap:8px;flex-wrap:wrap}.btn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 14px;border-radius:8px;font-size:14px;font-weight:500;color:#fff;background:#4e5058}.btn.primary{background:#5865f2}.btn.success{background:#248046}.btn.danger{background:#da373c}.btn:hover{text-decoration:none;filter:brightness(1.1)}.ext{font-size:12px;opacity:.8}
.ts{background:rgba(255,255,255,.06);border-radius:3px;padding:0 2px}.mention{background:rgba(88,101,242,.3);color:#c9cdfb;border-radius:3px;padding:0 2px;font-weight:500}
.spoiler{background:#1e1f22;color:#1e1f22;border-radius:3px}.unk{font-size:12px;color:#f0b232}
`;

function render(entries, { now = Date.now(), title = 'Aperçu des messages Discord' } = {}) {
  const ctx = { now };
  const parts = entries.map((e) => (e.section ? `<h1 class="page">${esc(e.section)}</h1>` : message(e, ctx)));
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS}</style></head><body><div class="wrap">${parts.join('\n')}</div></body></html>`;
}

/** Lit le journal ; une ligne tronquée (processus tué en pleine écriture) est ignorée. */
function readJsonl(file) {
  const out = [];
  let skipped = 0;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      skipped++;
    }
  }
  if (skipped) console.warn(`preview: ${skipped} ligne(s) illisible(s) ignorée(s)`);
  return out;
}

if (require.main === module) {
  const [input, output] = process.argv.slice(2);
  if (!input) {
    console.error('usage: node scripts/preview_webhooks.js capture.jsonl [apercu.html]');
    process.exit(2);
  }
  const html = render(readJsonl(input));
  if (output) fs.writeFileSync(output, html);
  else process.stdout.write(html);
}

module.exports = { render, markdown, inline, component, readJsonl, safeHref };
