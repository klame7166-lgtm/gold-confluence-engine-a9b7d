import { analyze, lotText } from "./signals.js";

const SECONDS = { "15min": 900, "1h": 3600, "4h": 14400, "1day": 86400 };
const SIGNAL_TF = "4h"; // الإعداد الوحيد الذي ربح أكثر مما خسر في الاختبار
const MIN_MATCHED = 3; // شمعة التأكيد + اثنان على الأقل من الثلاثة الباقية

// عطلة الذهب: من مساء الجمعة إلى ليل الأحد بتوقيت UTC
export function marketClosed(date) {
  const day = date.getUTCDay();
  const hour = date.getUTCHours();
  return day === 6 || (day === 0 && hour < 23) || (day === 5 && hour >= 22);
}

async function getCandles(interval, apiKey) {
  const url =
    `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=${interval}` +
    `&outputsize=201&timezone=UTC&apikey=${encodeURIComponent(apiKey)}`;
  const data = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json();
  if (!Array.isArray(data.values)) throw new Error(data.message || "No candle data");
  return data.values
    .map((v) => {
      const text = v.datetime.length > 10 ? v.datetime.replace(" ", "T") : v.datetime + "T00:00:00";
      return {
        time: Date.parse(text + "Z") / 1000,
        open: Number(v.open),
        high: Number(v.high),
        low: Number(v.low),
        close: Number(v.close),
      };
    })
    .sort((a, b) => a.time - b.time);
}

const reply = (body, status = 200) =>
  Response.json(body, {
    status,
    headers:
      status === 200
        ? { "Netlify-CDN-Cache-Control": "public, max-age=60", "Netlify-Vary": "query=tf" }
        : { "Cache-Control": "no-store" },
  });

export default async (req) => {
  const tf = new URL(req.url).searchParams.get("tf") || SIGNAL_TF;
  if (!Object.hasOwn(SECONDS, tf)) return reply({ error: "فريم غير معروف" }, 400);
  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey) return reply({ error: "مفتاح الأسعار غير مضبوط في Netlify" }, 500);

  try {
    const all = await getCandles(tf, apiKey);
    const now = Date.now() / 1000;
    const closed = all.filter((x) => x.time + SECONDS[tf] <= now);
    const isClosed = marketClosed(new Date(now * 1000));
    const last = closed[closed.length - 1];
    let signal = null;
    let reason = "";

    if (tf !== SIGNAL_TF) {
      reason = "الإشارات على فريم 4 ساعات فقط. باقي الفريمات لم تثبت في الاختبار.";
    } else if (isClosed) {
      reason = "السوق مغلق (عطلة نهاية الأسبوع).";
    } else if (!last || now - (last.time + SECONDS[tf]) > 2 * SECONDS[tf]) {
      reason = "البيانات متأخرة أو السوق فتح للتو.";
    } else {
      const daily = (await getCandles("1day", apiKey)).filter((x) => x.time + SECONDS["1day"] <= now);
      const found = closed.length >= 100 && daily.length >= 100 ? analyze(closed, [daily]) : null;
      if (closed.length < 100 || daily.length < 100) {
        reason = "البيانات غير كافية للتحليل.";
      } else if (!found || found.matched.length < MIN_MATCHED) {
        reason = "لم تكتمل شروط الاستراتيجية في آخر شمعة مغلقة.";
      } else {
        const buy = found.direction === "BUY";
        const done = all
          .filter((x) => x.time > last.time)
          .some((x) =>
            buy
              ? x.low <= Number(found.sl) || x.high >= Number(found.tp1)
              : x.high >= Number(found.sl) || x.low <= Number(found.tp1)
          );
        if (done) {
          reason = "ظهرت إشارة، لكن السعر وصل إلى الوقف أو الهدف. لا تدخل الآن.";
        } else {
          signal = {
            direction: found.direction,
            entry: found.entry,
            sl: found.sl,
            target: found.tp1,
            matched: found.matched,
            lot: lotText(found.risk),
            closedAt: last.time + SECONDS[tf],
          };
        }
      }
    }
    return reply({ tf, candles: all.slice(-120), marketClosed: isClosed, signal, reason });
  } catch (error) {
    console.log(error.message);
    return reply({ error: "تعذر جلب بيانات الأسعار. حاول بعد دقيقة." }, 502);
  }
};
