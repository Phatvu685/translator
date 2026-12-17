import {
  buildInterpreterInstructions,
  languageNames,
  supportedLanguages,
} from "../_gemini.js";

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(503).json({ error: "GEMINI_API_KEY chưa được cấu hình trên Vercel." });
    return;
  }

  const text = String(req.body?.text || "").trim();
  const sourceLanguage = String(req.body?.sourceLanguage || "vi").toLowerCase();
  const targetLanguage = String(req.body?.targetLanguage || "en").toLowerCase();

  if (!text) {
    res.status(400).json({ error: "Nội dung tin nhắn không được để trống." });
    return;
  }
  if (!supportedLanguages.has(sourceLanguage) || !supportedLanguages.has(targetLanguage)) {
    res.status(400).json({ error: "Ngôn ngữ chưa được hỗ trợ." });
    return;
  }

  const sourceName = languageNames[sourceLanguage];
  const targetName = languageNames[targetLanguage];
  const chatModel = process.env.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite";

  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chatModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: buildInterpreterInstructions(sourceName, targetName) }],
          },
          contents: [{ role: "user", parts: [{ text }] }],
        }),
      }
    );

    const data = (await upstream.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      error?: { message?: string };
    };

    if (!upstream.ok) {
      res.status(upstream.status || 502).json({
        error: data.error?.message || "Không thể dịch tin nhắn lúc này.",
      });
      return;
    }

    const translation =
      data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "";

    if (!translation) {
      res.status(502).json({ error: "AI chưa trả về bản dịch." });
      return;
    }

    res.status(200).json({ translation });
  } catch (error) {
    console.error("Vercel chat translate error:", error);
    res.status(500).json({ error: "Không thể kết nối dịch vụ dịch thuật." });
  }
}
