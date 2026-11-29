import { getDatabase } from "@netlify/database";

// ===== الإعدادات (عدّلها حسب حسابك) =====
const ACCOUNT_BALANCE = 1000; // رصيد الحساب بالدولار
const RISK_PERCENT = 1; // نسبة المخاطرة في الصفقة
const MAX_PER_DAY = 5; // أقصى عدد إشارات في اليوم
const MIN_RR = 2; // الهدف الأول = ضعف المخاطرة
const MIN_CONFLUENCE = 2; // عدد الاستراتيجيات المطلوب من 4
const COOLDOWN_CANDLES = 1; // لا يتكرر نفس الاتجاه خلال هذا العدد من الشموع
const SESSION_UTC = [7, 20]; // جلستا لندن ونيويورك بتوقيت UTC
const OUNCES_PER_LOT = 100; // تأكد منها لدى وسيطك
const SECONDS = { "15min": 900, "1h": 3600, "4h": 14400 };
const PLANS = [
  { tf: "1h", higher: ["4h"] },
  { tf: "15min", higher: ["1h", "4h"] },
];

// ===== مؤشرات =====
const ema = (values, period) => {
  const k = 2 / (period + 1);
  return values.reduce((prev, v) => (prev === null ? v : v * k + prev * (1 - k)), null);
};

const atr = (c, period = 14) => {
  const ranges = c.slice(-period).map((x, i) => {
    const prev = c[c.length - period + i - 1];
    return Math.max(x.high - x.low, Math.abs(x.high - prev.close), Math.abs(x.low - prev.close));
  });
  return ranges.reduce((a, b) => a + b, 0) / period;
};

const rsi = (c, period = 14) => {
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i].close - c[i - 1].close;
    const n = Math.min(i, period);
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  return loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
};

// البيع هو مرآة الشراء: نقلب الأسعار ونستخدم نفس القواعد
const mirror = (c) =>
  c.map((x) => ({ time: x.time, open: -x.open, high: -x.low, low: -x.high, close: -x.close }));

// ===== 1) SMC / ICT: سحب سيولة ثم فجوة FVG أو كسر هيكل =====
function smc(c) {
  const n = c.length;
  for (let s = n - 1; s >= n - 10; s--) {
    const before = c.slice(s - 20, s);
    const swingLow = Math.min(...before.map((x) => x.low));
    if (!(c[s].low < swingLow && c[s].close > swingLow)) continue;
    const swingHigh = Math.max(...c.slice(s - 5, s + 1).map((x) => x.high));
    for (let i = s + 1; i < n; i++) {
      const fvg = i - 2 >= s && c[i].low > c[i - 2].high;
      const bos = c[i].close > swingHigh;
      const stillValid = c.slice(s + 1).every((x) => x.low > c[s].low);
      if ((fvg || bos) && stillValid) return true;
    }
  }
  return false;
}

// ===== 2) العرض والطلب: عودة السعر لمنطقة سبقت اندفاعاً قوياً =====
function supplyDemand(c) {
  const n = c.length;
  const a = atr(c);
  const last = c[n - 1];
  for (let i = n - 4; i >= n - 60; i--) {
    const impulse = c[i + 1];
    if (impulse.close - impulse.open < 1.5 * a) continue;
    const zone = { low: c[i].low, high: c[i].high };
    const unbroken = c.slice(i + 2).every((x) => x.close >= zone.low);
    const left = c.slice(i + 2, n - 1).some((x) => x.low > zone.high);
    if (unbroken && left && last.low <= zone.high && last.close >= zone.low) return zone;
  }
  return null;
}

// ===== 3) حركة السعر: ابتلاع أو ذيل رفض أو شمعة استمرار مع الاتجاه =====
function priceAction(c) {
  const last = c[c.length - 1];
  const prev = c[c.length - 2];
  const range = last.high - last.low;
  const body = Math.abs(last.close - last.open);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const engulfing =
    prev.close < prev.open && last.close > last.open &&
    last.close >= prev.open && last.open <= prev.close;
  const pin = range > 0 && lowerWick >= 2 * body && (last.close - last.low) / range >= 0.66;
  const reversal = (engulfing || pin) && last.close > ema(c.map((x) => x.close), 50);
  const breakout = last.close > last.open && last.close > prev.high && trendUp(c);
  return reversal || breakout;
}

// ===== 4) الزخم وتوافق الفريمات =====
function trendUp(c) {
  const closes = c.map((x) => x.close);
  const slow = ema(closes, 50);
  return ema(closes, 20) > slow && closes[closes.length - 1] > slow;
}

function momentum(c, higher) {
  const r = rsi(c);
  return r > 50 && r < 70 && higher.every(trendUp);
}

export function analyze(candles, higherCandles) {
  const results = [];
  for (const direction of ["BUY", "SELL"]) {
    const isBuy = direction === "BUY";
    const c = isBuy ? candles : mirror(candles);
    const higher = isBuy ? higherCandles : higherCandles.map(mirror);
    // فلتر 1: لا صفقة عكس اتجاه الفريم الأعلى مباشرة
    if (!trendUp(higher[0])) continue;
    const zone = supplyDemand(c);
    const hasSmc = smc(c);
    // فلتر 2: شمعة تأكيد إلزامية
    if (!priceAction(c)) continue;
    const matched = ["حركة السعر"];
    if (hasSmc) matched.push("SMC/ICT");
    if (zone) matched.push("العرض والطلب");
    // بعد القلب يصبح RSI = 100 - الأصلي، لذلك شرط 50-70 صالح للاتجاهين
    if (momentum(c, higher)) matched.push("الزخم وتوافق الفريمات");
    if (matched.length < MIN_CONFLUENCE) continue;

    const a = atr(c);
    const close = c[c.length - 1].close;
    const entryHigh = zone ? Math.min(close, zone.high) : close;
    const entryLow = zone ? Math.max(zone.low, entryHigh - a) : close - 0.5 * a;
    const recentLow = Math.min(...c.slice(-10).map((x) => x.low));
    const sl = Math.min(recentLow, entryLow) - 0.25 * a;
    const risk = entryHigh - sl;
    if (!(risk > 0) || risk > 5 * a) continue;

    const p = (v) => (isBuy ? v : -v).toFixed(2);
    results.push({
      direction,
      matched,
      price: Math.abs(close),
      entry: isBuy ? `${p(entryLow)} - ${p(entryHigh)}` : `${p(entryHigh)} - ${p(entryLow)}`,
      sl: p(sl),
      risk,
      tp1: p(entryHigh + MIN_RR * risk),
      tp2: p(entryHigh + (MIN_RR + 1) * risk),
    });
  }
  return results.length === 1 ? results[0] : null; // تعارض الاتجاهين = لا إشارة
}

export function lotText(risk) {
  const budget = (ACCOUNT_BALANCE * RISK_PERCENT) / 100;
  const lot = Math.floor((budget / (risk * OUNCES_PER_LOT)) * 100 + 1e-9) / 100;
  if (lot >= 0.01) {
    return `📦 اللوت: ${lot.toFixed(2)} (مخاطرة ${(lot * risk * OUNCES_PER_LOT).toFixed(2)}$)`;
  }
  const minRisk = 0.01 * risk * OUNCES_PER_LOT;
  return `⛔ أقل لوت 0.01 يخاطر بـ ${minRisk.toFixed(2)}$ وهو أكبر من حدك ${budget.toFixed(2)}$. الأفضل تجاهل الصفقة.`;
}

// ===== البيانات (الشموع المغلقة فقط) =====
async function getCandles(interval, apiKey) {
  const url =
    `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=${interval}` +
    `&outputsize=200&timezone=UTC&apikey=${encodeURIComponent(apiKey)}`;
  const data = await (await fetch(url, { signal: AbortSignal.timeout(10000) })).json();
  if (!Array.isArray(data.values)) throw new Error(data.message || "No candle data");
  const now = Date.now() / 1000;
  return data.values
    .map((v) => ({
      time: Date.parse(v.datetime.replace(" ", "T") + "Z") / 1000,
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
    }))
    .filter((x) => x.time + SECONDS[interval] <= now)
    .sort((a, b) => a.time - b.time);
}

async function sendTelegram(text) {
  const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text }),
    signal: AbortSignal.timeout(8000),
  });
  const json = await res.json();
  if (!json.ok) throw new Error("Telegram: " + json.description);
}

export default async () => {
  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey || !process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) {
    console.log("Missing environment variables");
    return new Response("missing config", { status: 500 });
  }

  const data = {};
  for (const tf of Object.keys(SECONDS)) data[tf] = await getCandles(tf, apiKey);
  const db = getDatabase();

  for (const { tf, higher } of PLANS) {
    const candles = data[tf];
    if ([tf, ...higher].some((t) => data[t].length < 100)) {
      console.log(tf, "not enough data");
      continue;
    }
    const last = candles[candles.length - 1];
    if (Date.now() / 1000 - (last.time + SECONDS[tf]) > 2 * SECONDS[tf]) {
      console.log(tf, "market closed or stale data");
      continue;
    }
    const closedAt = new Date((last.time + SECONDS[tf]) * 1000);
    const hour = closedAt.getUTCHours();
    if (hour < SESSION_UTC[0] || hour >= SESSION_UTC[1]) {
      console.log(tf, "outside session");
      continue;
    }
    const signal = analyze(candles, higher.map((t) => data[t]));
    if (!signal) {
      console.log(tf, "no signal");
      continue;
    }

    const key = `${signal.direction}|${last.time}`;
    const [prev] = await db.sql`
      SELECT alert_key, EXTRACT(EPOCH FROM (NOW() - sent_at)) AS age
      FROM telegram_alert_state WHERE timeframe = ${tf}`;
    if (
      prev &&
      (prev.alert_key === key ||
        (prev.alert_key.startsWith(signal.direction + "|") &&
          Number(prev.age) < COOLDOWN_CANDLES * SECONDS[tf]))
    ) {
      console.log(tf, "already sent");
      continue;
    }

    const dayKey = `day|${new Date().toISOString().slice(0, 10)}`;
    const [day] = await db.sql`
      SELECT alert_key FROM telegram_alert_state WHERE timeframe = ${dayKey}`;
    const count = day ? Number(day.alert_key) : 0;
    if (count >= MAX_PER_DAY) {
      console.log("daily limit reached");
      break;
    }

    await sendTelegram(
      [
        `${signal.direction === "BUY" ? "🟢 إشارة شراء" : "🔴 إشارة بيع"} XAU/USD (${tf})`,
        `💰 السعر: ${signal.price.toFixed(2)}`,
        `🎯 منطقة الدخول: ${signal.entry}`,
        `🛑 وقف الخسارة: ${signal.sl}`,
        `✅ الهدف 1: ${signal.tp1}`,
        `🚀 الهدف 2: ${signal.tp2}`,
        lotText(signal.risk),
        `🧩 التوافق ${signal.matched.length}/4: ${signal.matched.join("، ")}`,
        "📰 تحقق من الأخبار الاقتصادية قبل الدخول.",
        "⚠️ للتجربة على حساب ديمو فقط: الاختبار على أسعار قديمة أظهر خسارة. ليست نصيحة مالية.",
      ].join("\n")
    );
    await db.sql`
      INSERT INTO telegram_alert_state (timeframe, alert_key, price, sent_at)
      VALUES (${tf}, ${key}, ${signal.price}, NOW())
      ON CONFLICT (timeframe) DO UPDATE
      SET alert_key = EXCLUDED.alert_key, price = EXCLUDED.price, sent_at = NOW()`;
    await db.sql`
      INSERT INTO telegram_alert_state (timeframe, alert_key, sent_at)
      VALUES (${dayKey}, ${String(count + 1)}, NOW())
      ON CONFLICT (timeframe) DO UPDATE
      SET alert_key = EXCLUDED.alert_key, sent_at = NOW()`;
    console.log(tf, "sent", signal.direction);
  }
  return new Response("ok");
};

export const config = { schedule: "1,16,31,46 7-19 * * 1-5" };
