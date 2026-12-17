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

  const sourceLanguage = String(req.body?.sourceLanguage || "vi").toLowerCase();
  const targetLanguage = String(req.body?.targetLanguage || "en").toLowerCase();

  if (!supportedLanguages.has(sourceLanguage) || !supportedLanguages.has(targetLanguage)) {
    res.status(400).json({ error: "Ngôn ngữ chưa được hỗ trợ." });
    return;
  }

  const sourceName = languageNames[sourceLanguage];
  const targetName = languageNames[targetLanguage];
  const geminiModel = process.env.GEMINI_LIVE_MODEL || "models/gemini-3.1-flash-live-preview";
  const expireTime = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1alpha/auth_tokens?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          uses: 1,
          expireTime,
          bidiGenerateContentSetup: {
            model: geminiModel,
            generationConfig: {
              responseModalities: ["AUDIO"],
              thinkingConfig: { thinkingBudget: 0 },
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: "Kore",
                  },
                },
              },
            },
            realtimeInputConfig: {
              automaticActivityDetection: {
                startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
                endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
                prefixPaddingMs: 60,
                silenceDurationMs: 200,
              },
            },
            systemInstruction: {
              parts: [{ text: buildInterpreterInstructions(sourceName, targetName) }],
            },
            outputAudioTranscription: {},
          },
        }),
      }
    );

    const data = (await upstream.json()) as {
      name?: string;
      error?: { message?: string };
    };

    if (!upstream.ok || !data.name) {
      res.status(upstream.status || 502).json({
        error: data.error?.message || "Không tạo được phiên Gemini Live.",
      });
      return;
    }

    res.status(200).json({ token: data.name, model: geminiModel });
  } catch (error) {
    console.error("Vercel token error:", error);
    res.status(500).json({ error: "Không thể kết nối dịch vụ Gemini Live." });
  }
}
