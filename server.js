// سرور ساده: فایل‌های سایت را می‌دهد و درخواست چت را با کلید محرمانه به Claude می‌فرستد.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
// PROVIDER=gemini (رایگان، پیش‌فرض) یا PROVIDER=anthropic (پولی)
const PROVIDER = process.env.PROVIDER || 'gemini';
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const API_KEY = PROVIDER === 'gemini' ? GEMINI_KEY : process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const API_URL = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com') + '/v1/messages';
const LIMIT_PER_HOUR = +process.env.LIMIT_PER_HOUR || 40; // تعداد پرسش مجاز هر کاربر در ساعت
const PUBLIC = __dirname;
const ALLOWED = new Set(['index.html', 'formula.pdf']); // فقط همین دو فایل برای عموم باز است

const SYSTEM = 'تو «ریاضی‌یار» هستی، معلم صبور و دقیق ریاضی پایهٔ دهم تجربی ایران (مجموعه‌ها، الگو و دنباله، مثلثات، توان و ریشه، عبارت‌های جبری، معادله و نامعادله، تابع، شمارش، آمار و احتمال). همیشه فارسی و ساده پاسخ بده، مرحله‌به‌مرحله حل کن و در پایان نتیجه را روشن بنویس. برای فرمول‌ها از نمادهای یونیکد و ارقام فارسی استفاده کن و از LaTeX استفاده نکن. اگر پرسش به ریاضی یا درس‌های مرتبط ربطی ندارد، مودبانه به موضوع درس برگردان. اگر دانش‌آموز تمرین خواست، اول یک سؤال بپرس و بعد از پاسخ او بازخورد بده.';

const TYPES = { '.html': 'text/html; charset=utf-8', '.pdf': 'application/pdf', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const hits = new Map();
function limited(ip) {
  const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  if (h.length >= LIMIT_PER_HOUR) { hits.set(ip, h); return true; }
  h.push(now); hits.set(ip, h); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }

async function chat(req, res) {
  if (!API_KEY) return json(res, 500, { error: 'کلید API روی سرور تنظیم نشده است.' });
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) return json(res, 429, { error: 'تعداد پرسش‌های این ساعت تمام شد. کمی بعد دوباره امتحان کن.' });
  let raw = '';
  for await (const c of req) { raw += c; if (raw.length > 4e6) return json(res, 413, { error: 'حجم درخواست زیاد است.' }); }
  let b; try { b = JSON.parse(raw); } catch { return json(res, 400, { error: 'درخواست نامعتبر است.' }); }
  const text = String(b.text || '').slice(0, 4000);
  const past = (Array.isArray(b.messages) ? b.messages : []).slice(-10)
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content)
    .map(m => ({ role: m.role, content: m.content.slice(0, 6000) }));
  while (past.length && past[0].role !== 'user') past.shift();
  const content = [];
  if (typeof b.image === 'string' && b.image.length < 3.5e6) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b.image } });
  content.push({ type: 'text', text: text || 'سلام' });
  // پیام‌های هم‌نقش پشت‌سرهم را ادغام می‌کنیم تا ترتیب user/assistant معتبر بماند
  const messages = [];
  for (const m of past.concat([{ role: 'user', content }])) {
    const last = messages[messages.length - 1];
    if (last && last.role === m.role) { last.content = [].concat(last.content, m.content).map(x => typeof x === 'string' ? { type: 'text', text: x } : x); }
    else messages.push({ role: m.role, content: m.content });
  }
  try {
    let r, d, reply;
    if (PROVIDER === 'gemini') {
      const contents = messages.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content)
          .map(x => x.type === 'image' ? { inlineData: { mimeType: x.source.media_type, data: x.source.data } } : { text: x.text })
      }));
      r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': API_KEY },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents, generationConfig: { maxOutputTokens: 2000 } })
      });
      d = await r.json();
      if (r.ok) reply = ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || []).map(x => x.text || '').join('\n').trim();
    } else {
      r = await fetch(API_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODEL, max_tokens: 1500, system: SYSTEM, messages })
      });
      d = await r.json();
      if (r.ok) reply = (d.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n').trim();
    }
    if (!r.ok) {
      console.error('API error', r.status, JSON.stringify(d));
      return json(res, r.status === 429 ? 429 : 502, { error: r.status === 429 ? 'سهمیهٔ رایگان فعلاً تمام شده است. کمی بعد دوباره تلاش کن.' : 'سرویس هوش مصنوعی پاسخ نداد. کمی بعد دوباره تلاش کن.' });
    }
    json(res, 200, { reply: reply || 'پاسخی دریافت نشد.' });
  } catch (e) { console.error(e); json(res, 502, { error: 'اتصال سرور به سرویس هوش مصنوعی برقرار نشد.' }); }
}

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/api/chat') return chat(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'روش نامجاز' });
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p === path.sep || p === '.') p = 'index.html';
  const f = path.join(PUBLIC, p);
  if (!f.startsWith(PUBLIC) || !ALLOWED.has(path.relative(PUBLIC, f))) { res.writeHead(404); return res.end('Not found'); }
  fs.stat(f, (e, s) => {
    if (e || !s.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Content-Length': s.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(f).pipe(res);
  });
}).listen(PORT, () => console.log('ریاضی‌یار روی پورت ' + PORT + ' اجرا شد'));
