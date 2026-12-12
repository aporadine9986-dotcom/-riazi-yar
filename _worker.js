// Cloudflare Pages: سایت را می‌دهد و درخواست چت را با کلید محرمانه به Gemini می‌فرستد.
const SYSTEM = 'تو «ریاضی‌یار» هستی، معلم صبور و دقیق ریاضی پایهٔ دهم تجربی ایران (مجموعه‌ها، الگو و دنباله، مثلثات، توان و ریشه، عبارت‌های جبری، معادله و نامعادله، تابع، شمارش، آمار و احتمال). همیشه فارسی و ساده پاسخ بده، مرحله‌به‌مرحله حل کن و در پایان نتیجه را روشن بنویس. برای فرمول‌ها از نمادهای یونیکد و ارقام فارسی استفاده کن و از LaTeX استفاده نکن. اگر پرسش به ریاضی یا درس‌های مرتبط ربطی ندارد، مودبانه به موضوع درس برگردان. اگر دانش‌آموز تمرین خواست، اول یک سؤال بپرس و بعد از پاسخ او بازخورد بده.';

const json = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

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
  const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents, generationConfig: { maxOutputTokens: 2000 } })
    });
    const d = await r.json();
    if (!r.ok) {
      console.log('Gemini error', r.status, JSON.stringify(d));
      const msg = d && d.error && d.error.message || '';
      if (r.status === 429) return json(429, { error: 'سهمیهٔ رایگان فعلاً تمام شده است. کمی بعد دوباره تلاش کن.' });
      if (/location/i.test(msg)) return json(502, { error: 'گوگل از این منطقهٔ سرور پاسخ نمی‌دهد.' });
      return json(502, { error: 'سرویس هوش مصنوعی پاسخ نداد. کمی بعد دوباره تلاش کن.' });
    }
    const reply = ((d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || []).map(x => x.text || '').join('\n').trim();
    return json(200, { reply: reply || 'پاسخی دریافت نشد.' });
  } catch (e) { return json(502, { error: 'اتصال به سرویس هوش مصنوعی برقرار نشد.' }); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/chat') return request.method === 'POST' ? chat(request, env) : json(405, { error: 'روش نامجاز' });
    return env.ASSETS.fetch(request);
  }
};
