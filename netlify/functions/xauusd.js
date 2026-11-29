export const handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  const q = event.queryStringParameters || {};
  const wantsNotify = q.notify === "1" || q.test === "1";

  // إرسال Telegram مسموح فقط لمن يملك المفتاح السري
  const secret = process.env.NOTIFY_SECRET;
  if (wantsNotify && (!secret || q.key !== secret)) {
    return {
      statusCode: 401,
      headers,
      body: JSON.stringify({ error: "Unauthorized" }),
    };
  }

  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Missing TWELVEDATA_API_KEY" }),
    };
  }

  try {
    const url = `https://api.twelvedata.com/price?symbol=XAU/USD&apikey=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url);
    const data = await res.json();
    const price = Number(data.price);

    if (!Number.isFinite(price) || price <= 0) {
      return {
        statusCode: 503,
        headers,
        body: JSON.stringify({ error: data.message || "Price unavailable" }),
      };
    }

    let telegram = "skipped";
    if (wantsNotify) {
      const token = process.env.TELEGRAM_BOT_TOKEN;
      const chatId = process.env.TELEGRAM_CHAT_ID;
      if (!token || !chatId) {
        telegram = "not_configured";
      } else {
        const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: `XAU/USD: ${price.toFixed(2)}`,
          }),
        });
        const tgJson = await tgRes.json();
        telegram = tgJson && tgJson.ok ? "sent" : "failed";
      }
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        symbol: "XAU/USD",
        price,
        telegram,
      }),
    };
  } catch (err) {
    console.error(err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Request failed" }),
    };
  }
};
