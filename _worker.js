// Cloudflare Pages: سایت را می‌دهد و درخواست چت را با کلید محرمانه به Gemini می‌فرستد.
const SYSTEM = 'تو «ریاضی‌یار» هستی، معلم صبور و دقیق ریاضی پایهٔ دهم تجربی ایران (مجموعه‌ها، الگو و دنباله، مثلثات، توان و ریشه، عبارت‌های جبری، معادله و نامعادله، تابع، شمارش، آمار و احتمال). همیشه فارسی و ساده پاسخ بده، مرحله‌به‌مرحله حل کن و در پایان نتیجه را روشن بنویس. برای فرمول‌ها از نمادهای یونیکد و ارقام فارسی استفاده کن و از LaTeX استفاده نکن. اگر پرسش به ریاضی یا درس‌های مرتبط ربطی ندارد، مودبانه به موضوع درس برگردان. اگر دانش‌آموز تمرین خواست، اول یک سؤال بپرس و بعد از پاسخ او بازخورد بده.';

const CORS = { 'Access-Control-Allow-Origin': 'https://aporadine9986-dotcom.github.io', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
const json = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS } });

async function chat(request, env) {
  if (!env.GEMINI_API_KEY) return json(500, { error: 'کلید GEMINI_API_KEY تنظیم نشده است.' });
  let b;
  try { b = await request.json(); } catch { return json(400, { error: 'درخواست نامعتبر است.' }); }
  const text = String(b.text || '').slice(0, 4000) || 'سلام';
  const past = (Array.isArray(b.messages) ? b.messages : []).slice(-10)
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content)
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content.slice(0, 6000) }] }));
  while (past.length && past[0].role !== 'user') past.shift();
  const parts = [];
  if (typeof b.image === 'string' && b.image.length < 3.5e6) parts.push({ inlineData: { mimeType: 'image/jpeg', data: b.image } });
  parts.push({ text });
  const contents = [];
  for (const m of past.concat([{ role: 'user', parts }])) {
    const last = contents[contents.length - 1];
    if (last && last.role === m.role) last.parts = last.parts.concat(m.parts); else contents.push(m);
  }
  const base = 'https://generativelanguage.googleapis.com/v1beta/';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY };
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents, generationConfig: { maxOutputTokens: 2000 } });
  const call = (model) => fetch(base + 'models/' + model + ':generateContent', { method: 'POST', headers, body });
  // فهرست مدل‌های حساب را می‌گیریم تا اگر مدلی سهمیهٔ رایگان نداشت، مدل بعدی را امتحان کنیم
  async function listModels() {
    const r = await fetch(base + 'models?pageSize=200', { headers });
    if (!r.ok) return [];
    const d = await r.json();
    const names = (d.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace('models/', ''))
      .filter(n => /(flash|gemma)/i.test(n) && !/(image|tts|live|audio|thinking|preview-\d|exp|embedding|robotics|computer)/i.test(n));
    // اول مدل‌های Gemini (جدیدترین)، بعد بقیه
    const rank = n => (/^gemini/i.test(n) ? 0 : 1);
    names.sort((x, y) => rank(x) - rank(y) || y.localeCompare(x, 'en', { numeric: true }));
    return names;
  }
  try {
    const tried = [];
    const first = env.GEMINI_MODEL || 'gemini-2.5-flash';
    let r = await call(first); tried.push(first + ':' + r.status);
    let model = first;
    const retry = c => c === 404 || c === 429 || c === 500 || c === 503;
    if (retry(r.status)) {
      const list = (await listModels()).filter(n => n !== first).slice(0, 8);
      for (const n of list) {
        r = await call(n); model = n; tried.push(n + ':' + r.status);
        if (!retry(r.status)) break;
      }
    }
    const d = await r.json();
    if (!r.ok) {
      const msg = (d && d.error && d.error.message || '').slice(0, 140);
      console.log('Gemini error', tried.join(' '), msg);
      if (retry(r.status) && r.status !== 404) return json(r.status === 429 ? 429 : 503, { error: 'همهٔ مدل‌ها شلوغ‌اند یا سهمیهٔ رایگانشان تمام است. کمی بعد دوباره تلاش کن (' + tried.join('، ') + ')' });
      return json(502, { error: 'سرویس هوش مصنوعی پاسخ نداد (' + r.status + ' | ' + model + ' | ' + msg + ')' });
    }
    const reply = ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || []).map(x => x.text || '').join('\n').trim();
    return json(200, { reply: reply || 'پاسخی دریافت نشد.' });
  } catch (e) { return json(502, { error: 'اتصال به سرویس هوش مصنوعی برقرار نشد.' }); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/chat' && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/api/chat') return request.method === 'POST' ? chat(request, env) : json(405, { error: 'روش نامجاز' });
    return env.ASSETS.fetch(request);
  }
};
