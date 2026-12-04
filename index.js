
const ADMIN_ID = "5151757168";
const CHANNEL = "@BeastRobux";
const PRIZE = 35000;

async function tg(method, body) {
  const response = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN()}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );

  const data = await response.json();
  if (!data.ok) throw new Error(data.description || "Telegram API error");
  return data.result;
}

function BOT_TOKEN() {
  return globalThis.ENV.BOT_TOKEN;
}

async function verifyInitData(initData) {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;

  params.delete("hash");

  const checkString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const encoder = new TextEncoder();

  const secretKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const secret = await crypto.subtle.sign(
    "HMAC",
    secretKey,
    encoder.encode(globalThis.ENV.BOT_TOKEN)
  );

  const key = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(checkString)
  );

  const calculated = [...new Uint8Array(signature)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");

  if (calculated !== hash) return null;

  const authDate = Number(params.get("auth_date"));
  if (!authDate || Date.now() / 1000 - authDate > 86400) return null;

  try {
    return JSON.parse(params.get("user"));
  } catch {
    return null;
  }
}

async function checkSubscription(userId) {
  try {
    const member = await tg("getChatMember", {
      chat_id: CHANNEL,
      user_id: userId
    });

    return ["member", "administrator", "creator"].includes(member.status) ||
      (member.status === "restricted" && member.is_member);
  } catch {
    return false;
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ENV.WEBAPP_URL,
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
    }
  });
}

async function claim(request) {
  const body = await request.json();
  const user = await verifyInitData(body.initData || "");

  if (!user) return json({ error: "Не удалось проверить Telegram." }, 401);

  const username = String(body.robloxUsername || "").trim();

  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
    return json({ error: "Проверь Roblox username (3–20 символов)." }, 400);
  }

  const subscribed = await checkSubscription(user.id);
  if (!subscribed) {
    return json({ error: "Сначала подпишись на канал @BeastRobux." }, 403);
  }

  const key = `claim:${user.id}`;
  const existing = await KV.get(key);

  if (existing) {
    return json({
      error: "Ты уже отправлял заявку. Дождись решения администратора."
    }, 409);
  }

  const id = crypto.randomUUID().slice(0, 8);
  const record = {
    id,
    telegramId: String(user.id),
    telegramUsername: user.username || "не указан",
    robloxUsername: username,
    prize: PRIZE,
    status: "pending",
    createdAt: new Date().toISOString()
  };

  await KV.put(key, JSON.stringify(record));
  await KV.put(`request:${id}`, JSON.stringify(record));

  const message =
    `🎁 НОВАЯ ЗАЯВКА BEASTROBUX\n\n` +
    `🏆 Приз: ${PRIZE.toLocaleString("en-US")} Robux\n` +
    `👤 Roblox: ${username}\n` +
    `📱 Telegram: @${record.telegramUsername}\n` +
    `🆔 ID: ${user.id}\n` +
    `📋 Заявка: ${id}\n\n` +
    `Статус: ожидает проверки`;

  await tg("sendMessage", {
    chat_id: ADMIN_ID,
    text: message,
    reply_markup: {
      inline_keyboard: [[
        { text: "✅ Одобрить", callback_data: `approve:${id}` },
        { text: "❌ Отклонить", callback_data: `reject:${id}` }
      ]]
    }
  });

  return json({ success: true, message: "Заявка отправлена администратору!" });
}

async function telegramWebhook(request) {
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");

  if (secret !== ENV.TELEGRAM_WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 });
  }

  const update = await request.json();

  if (update.message?.text === "/start") {
    const chatId = update.message.chat.id;

    await tg("sendMessage", {
      chat_id: chatId,
      text: "🐺 Добро пожаловать в BEAST ROBUX!\n\nОткрой приложение и участвуй в раздаче.",
      reply_markup: {
        inline_keyboard: [[
          {
            text: "🎁 Открыть BeastRobux",
            web_app: { url: ENV.WEBAPP_URL }
          }
        ]]
      }
    });
  }

  const callback = update.callback_query;

  if (callback) {
    const adminId = String(callback.from.id);

    if (adminId !== ADMIN_ID) {
      await tg("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Нет доступа."
      });
      return new Response("OK");
    }

    const [action, id] = callback.data.split(":");

    if (!["approve", "reject"].includes(action)) {
      return new Response("OK");
    }

    const raw = await KV.get(`request:${id}`);

    if (!raw) {
      await tg("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Заявка не найдена."
      });
      return new Response("OK");
    }

    const record = JSON.parse(raw);

    if (record.status !== "pending") {
      await tg("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Заявка уже обработана."
      });
      return new Response("OK");
    }

    record.status = action === "approve" ? "approved" : "rejected";
    record.processedAt = new Date().toISOString();

    await KV.put(`request:${id}`, JSON.stringify(record));
    await KV.put(`claim:${record.telegramId}`, JSON.stringify(record));

    const userMessage = action === "approve"
      ? "✅ Твоя заявка на 35 000 Robux одобрена! Администратор свяжется с тобой для организации выплаты."
      : "❌ Твоя заявка отклонена. Если считаешь это ошибкой, обратись к администратору.";

    await tg("sendMessage", {
      chat_id: record.telegramId,
      text: userMessage
    });

    await tg("answerCallbackQuery", {
      callback_query_id: callback.id,
      text: action === "approve" ? "Заявка одобрена!" : "Заявка отклонена."
    });

    await tg("editMessageReplyMarkup", {
      chat_id: callback.message.chat.id,
      message_id: callback.message.message_id,
      reply_markup: { inline_keyboard: [] }
    });
  }

  return new Response("OK");
}

async function handle(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      headers: {
        "Access-Control-Allow-Origin": ENV.WEBAPP_URL,
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
      }
    });
  }

  const url = new URL(request.url);

  if (url.pathname === "/telegram" && request.method === "POST") {
    return telegramWebhook(request);
  }

  if (url.pathname === "/api/claim" && request.method === "POST") {
    return claim(request);
  }

  if (url.pathname === "/api/status" && request.method === "GET") {
    return json({ online: true, prize: PRIZE });
  }

  return new Response("BEAST ROBUX API ONLINE");
}

export default {
  async fetch(request, env) {
    globalThis.ENV = env;
    return handle(request);
  }
};
