import { useEffect, useRef, useState } from "react";
import { supabase } from "./lib/supabase";

type Language = { code: string; iso: string; bcp47: string; label: string; subLabel: string };
type VoiceTranscript = { id: string; text: string; createdAt: number };
type ChatMessage = { id: string; role: "user" | "ai"; text: string; createdAt: number };
type PickingSide = "source" | "target" | null;
type ActiveTab = "voice" | "chat";

const LANGUAGES: Language[] = [
  { code: "vi", iso: "VI", bcp47: "vi-VN", label: "Tiếng Việt", subLabel: "Vietnamese" },
  { code: "en", iso: "EN", bcp47: "en-US", label: "English", subLabel: "Tiếng Anh" },
  { code: "ja", iso: "JA", bcp47: "ja-JP", label: "日本語", subLabel: "Tiếng Nhật" },
  { code: "ko", iso: "KO", bcp47: "ko-KR", label: "한국어", subLabel: "Tiếng Hàn" },
  { code: "zh", iso: "ZH", bcp47: "zh-CN", label: "中文", subLabel: "Tiếng Trung" },
  { code: "fr", iso: "FR", bcp47: "fr-FR", label: "Français", subLabel: "Tiếng Pháp" },
  { code: "th", iso: "TH", bcp47: "th-TH", label: "ไทย", subLabel: "Tiếng Thái" },
  { code: "es", iso: "ES", bcp47: "es-ES", label: "Español", subLabel: "Tiếng Tây Ban Nha" },
  { code: "de", iso: "DE", bcp47: "de-DE", label: "Deutsch", subLabel: "Tiếng Đức" },
  { code: "it", iso: "IT", bcp47: "it-IT", label: "Italiano", subLabel: "Tiếng Ý" },
  { code: "pt", iso: "PT", bcp47: "pt-PT", label: "Português", subLabel: "Tiếng Bồ Đào Nha" },
];

const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
const USE_SUPABASE_EDGE = import.meta.env.VITE_USE_SUPABASE_EDGE === "true";

const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;

function guessSpeechLang(text: string, fallbackBcp47: string): string {
  if (/[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i.test(text)) {
    return "vi-VN";
  }
  if (/[\u3040-\u30ff]/.test(text)) return "ja-JP";
  if (/[\uac00-\ud7af]/.test(text)) return "ko-KR";
  if (/[\u4e00-\u9fff]/.test(text)) return "zh-CN";
  if (/[\u0e00-\u0e7f]/.test(text)) return "th-TH";
  return fallbackBcp47;
}

function downsampleToInt16(input: Float32Array, sourceRate: number, targetRate: number): Int16Array {
  if (sourceRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = sourceRate / targetRate;
  const newLength = Math.floor(input.length / ratio);
  const out = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;

  while (offsetResult < newLength) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? accum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 0x8000;
  }
  return float32;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("voice");
  const [sourceLanguage, setSourceLanguage] = useState("vi");
  const [targetLanguage, setTargetLanguage] = useState("en");
  const [pickingSide, setPickingSide] = useState<PickingSide>(null);

  // Voice state
  const [connecting, setConnecting] = useState(false);
  const [live, setLive] = useState(false);
  const [muted, setMuted] = useState(false);
  const [echoGuard, setEchoGuard] = useState(true);
  const [status, setStatus] = useState("Sẵn sàng phiên dịch");
  const [voiceTranscripts, setVoiceTranscripts] = useState<VoiceTranscript[]>([]);
  const [streamingText, setStreamingText] = useState("");

  // Chat state (completely separate from Voice)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [sendingChat, setSendingChat] = useState(false);
  const [chatAutoSpeak, setChatAutoSpeak] = useState(true);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [supabaseReady, setSupabaseReady] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextPlayTimeRef = useRef(0);
  const pendingTranscriptRef = useRef("");
  const mutedRef = useRef(false);
  const echoGuardRef = useRef(true);
  const aiSpeakingUntilRef = useRef(0);
  const shouldStayLiveRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const sessionIdRef = useRef<string | null>(null);
  const sourceLanguageRef = useRef(sourceLanguage);
  const targetLanguageRef = useRef(targetLanguage);

  const sourceLangObj = LANGUAGES.find((item) => item.code === sourceLanguage) || LANGUAGES[0];
  const targetLangObj = LANGUAGES.find((item) => item.code === targetLanguage) || LANGUAGES[1];

  useEffect(() => {
    sourceLanguageRef.current = sourceLanguage;
  }, [sourceLanguage]);

  useEffect(() => {
    targetLanguageRef.current = targetLanguage;
  }, [targetLanguage]);

  useEffect(() => {
    echoGuardRef.current = echoGuard;
  }, [echoGuard]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages.length]);

  useEffect(() => {
    mountedRef.current = true;

    async function initSupabase() {
      if (!supabase) return;
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData.session) {
          await supabase.auth.signInAnonymously();
        }
        const { data: rows, error } = await supabase
          .from("translations")
          .select("id, translated_text, created_at")
          .order("created_at", { ascending: false })
          .limit(30);

        if (!error && rows && mountedRef.current) {
          setVoiceTranscripts(
            rows.map((r) => ({
              id: r.id,
              text: r.translated_text,
              createdAt: new Date(r.created_at).getTime(),
            }))
          );
          setSupabaseReady(true);
        }
      } catch {
        // Keep local state working if tables aren't pushed yet.
      }
    }

    void initSupabase();

    return () => {
      mountedRef.current = false;
      void stopSession(false);
    };
  }, []);

  function selectLanguage(code: string) {
    if (pickingSide === "source") {
      if (code === targetLanguage) {
        setTargetLanguage(sourceLanguage);
      }
      setSourceLanguage(code);
    } else if (pickingSide === "target") {
      if (code === sourceLanguage) {
        setSourceLanguage(targetLanguage);
      }
      setTargetLanguage(code);
    }
    setPickingSide(null);
  }

  function swapLanguages() {
    if (live || connecting) return;
    setSourceLanguage(targetLanguage);
    setTargetLanguage(sourceLanguage);
  }

  function commitVoiceTranscript(text: string) {
    const clean = text.trim();
    if (!clean || !mountedRef.current) return;

    const localId = `${Date.now()}-${Math.random()}`;
    setVoiceTranscripts((current) =>
      [{ id: localId, text: clean, createdAt: Date.now() }, ...current].slice(0, 40)
    );

    if (supabase) {
      void supabase
        .from("translations")
        .insert({
          session_id: sessionIdRef.current,
          target_language: targetLanguageRef.current,
          translated_text: clean,
        })
        .select("id")
        .single()
        .then(({ data }) => {
          if (data?.id && mountedRef.current) {
            setVoiceTranscripts((curr) =>
              curr.map((item) => (item.id === localId ? { ...item, id: data.id } : item))
            );
          }
        });
    }
  }

  function speakMessage(text: string, id?: string) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setErrorMsg("Trình duyệt không hỗ trợ phát giọng nói.");
      return;
    }

    const wasSpeakingSame = Boolean(id && speakingId === id);
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
    }
    if (wasSpeakingSame) {
      setSpeakingId(null);
      return;
    }

    const fallback =
      targetLangObj.code === "vi" ? sourceLangObj.bcp47 : targetLangObj.bcp47;
    const lang = guessSpeechLang(text, fallback);

    const startSpeak = () => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      const voices = window.speechSynthesis.getVoices();
      const langPrefix = lang.split("-")[0].toLowerCase();
      const matchedVoice =
        voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
        voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
      if (matchedVoice) {
        utterance.voice = matchedVoice;
      }
      utterance.rate = 1;
      if (id) setSpeakingId(id);
      utterance.onend = () => {
        if (mountedRef.current) setSpeakingId(null);
      };
      utterance.onerror = () => {
        if (mountedRef.current) setSpeakingId(null);
      };
      window.speechSynthesis.speak(utterance);
    };

    window.setTimeout(startSpeak, 30);
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || sendingChat) return;

    setErrorMsg(null);
    setChatInput("");
    const userMsgId = `u-${Date.now()}-${Math.random()}`;
    setChatMessages((curr) =>
      [...curr, { id: userMsgId, role: "user" as const, text, createdAt: Date.now() }].slice(-50)
    );

    setSendingChat(true);
    try {
      const chatEndpoint = API_URL ? `${API_URL}/api/translate/chat` : "/api/translate/chat";
      const response = await fetch(chatEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          sourceLanguage,
          targetLanguage,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.translation) {
        throw new Error(data.error || "Không thể dịch tin nhắn lúc này.");
      }

      const aiMsgId = `a-${Date.now()}-${Math.random()}`;
      setChatMessages((curr) =>
        [
          ...curr,
          { id: aiMsgId, role: "ai" as const, text: data.translation, createdAt: Date.now() },
        ].slice(-50)
      );
      if (chatAutoSpeak) {
        speakMessage(data.translation, aiMsgId);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không thể dịch tin nhắn.";
      setErrorMsg(message);
    } finally {
      if (mountedRef.current) setSendingChat(false);
    }
  }

  async function clearVoiceHistory() {
    setVoiceTranscripts([]);
    if (supabase) {
      const { data: userData } = await supabase.auth.getUser();
      if (userData.user) {
        await supabase.from("translations").delete().eq("user_id", userData.user.id);
      }
    }
  }

  function stopPlaybackQueue() {
    activeSourcesRef.current.forEach((node) => {
      try {
        node.stop();
      } catch {
        // ignore
      }
    });
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextPlayTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextPlayTimeRef.current = 0;
    }
  }

  function enqueuePcmAudio(base64Data: string) {
    const ctx = outputCtxRef.current;
    if (!ctx) return;

    if (ctx.state === "suspended") {
      void ctx.resume();
    }

    const samples = base64ToFloat32(base64Data);
    if (samples.length === 0) return;

    const buffer = ctx.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.005, nextPlayTimeRef.current);
    source.start(startAt);
    nextPlayTimeRef.current = startAt + buffer.duration;

    activeSourcesRef.current.add(source);
    aiSpeakingUntilRef.current =
      performance.now() + Math.max(0, (startAt + buffer.duration - now) * 1000) + 120;
    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0 && mountedRef.current) {
        aiSpeakingUntilRef.current = performance.now() + 120;
        setStatus(mutedRef.current ? "Microphone đang tắt" : "Đang lắng nghe hai chiều...");
      }
    };
  }

  function handleServerMessage(raw: string) {
    try {
      const msg = JSON.parse(raw);

      if (msg.error?.message) {
        setErrorMsg(msg.error.message);
        setStatus(msg.error.message);
        return;
      }

      if (msg.setupComplete) {
        if (!mountedRef.current) return;
        setLive(true);
        setConnecting(false);
        setStatus("Đang lắng nghe hai chiều...");
        return;
      }

      const sc = msg.serverContent;
      if (!sc) return;

      if (sc.interrupted) {
        stopPlaybackQueue();
        if (pendingTranscriptRef.current.trim()) {
          commitVoiceTranscript(pendingTranscriptRef.current);
          pendingTranscriptRef.current = "";
        }
        setStreamingText("");
        setStatus("Đang nghe người nói...");
        return;
      }

      const parts = sc.modelTurn?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          const inlineData = part?.inlineData;
          if (inlineData?.data && String(inlineData.mimeType || "").startsWith("audio/pcm")) {
            setStatus("AI đang phát bản dịch...");
            enqueuePcmAudio(inlineData.data);
          }
        }
      }

      if (sc.outputTranscription?.text) {
        pendingTranscriptRef.current += sc.outputTranscription.text;
        setStreamingText(pendingTranscriptRef.current);
      }

      if (sc.turnComplete) {
        if (pendingTranscriptRef.current.trim()) {
          commitVoiceTranscript(pendingTranscriptRef.current);
          pendingTranscriptRef.current = "";
        }
        setStreamingText("");
        setStatus(mutedRef.current ? "Microphone đang tắt" : "Đang lắng nghe hai chiều...");
      }
    } catch {
      // Ignore malformed messages.
    }
  }

  async function openLiveWebSocket(srcLang: string, tgtLang: string) {
    let wsUrl: string;
    let setupPayload: Record<string, unknown> | null = null;

    if (USE_SUPABASE_EDGE && SUPABASE_URL) {
      const params = new URLSearchParams({ sourceLanguage: srcLang, targetLanguage: tgtLang }).toString();
      const wsBase = SUPABASE_URL.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
      wsUrl = `${wsBase}/functions/v1/gemini-live?${params}`;
    } else {
      const tokenEndpoint = API_URL ? `${API_URL}/api/gemini/token` : "/api/gemini/token";
      const tokenRes = await fetch(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceLanguage: srcLang, targetLanguage: tgtLang }),
      });
      const tokenData = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenData.token) {
        throw new Error(tokenData.error || "Không tạo được phiên Gemini Live.");
      }
      wsUrl =
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=" +
        encodeURIComponent(tokenData.token);
      setupPayload = { setup: { model: tokenData.model } };
    }

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error("Hết thời gian kết nối tới Gemini Live."));
      }, 10000);

      ws.onopen = () => {
        window.clearTimeout(timer);
        if (setupPayload) {
          ws.send(JSON.stringify(setupPayload));
        }
        resolve();
      };
      ws.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Không kết nối được Gemini Live."));
      };
    });

    ws.onmessage = async (event) => {
      const text = typeof event.data === "string" ? event.data : await event.data.text();
      handleServerMessage(text);
    };

    ws.onclose = (event) => {
      if (!mountedRef.current) return;
      if (shouldStayLiveRef.current) {
        setStatus("Đang giữ cuộc trò chuyện · Kết nối lại...");
        reconnectTimerRef.current = window.setTimeout(() => {
          if (!mountedRef.current || !shouldStayLiveRef.current) return;
          void openLiveWebSocket(sourceLanguageRef.current, targetLanguageRef.current).catch(() => {
            if (mountedRef.current && shouldStayLiveRef.current) {
              setErrorMsg("Mất kết nối tạm thời. Đang thử lại...");
            }
          });
        }, 800);
        return;
      }
      if (event.code !== 1000 && event.reason) {
        setErrorMsg(event.reason);
      }
      void stopSession(false);
      setStatus("Đã kết thúc phiên dịch");
    };

    ws.onerror = () => {
      if (!mountedRef.current) return;
      if (!shouldStayLiveRef.current) {
        setErrorMsg("Kết nối WebSocket gặp lỗi.");
      }
    };
  }

  async function startSession() {
    if (connecting || live) return;
    setErrorMsg(null);
    pendingTranscriptRef.current = "";
    shouldStayLiveRef.current = true;

    if (!navigator.mediaDevices?.getUserMedia) {
      shouldStayLiveRef.current = false;
      const msg =
        "Trình duyệt không hỗ trợ hoặc chặn microphone (cần chạy trên localhost hoặc HTTPS).";
      setErrorMsg(msg);
      setStatus("Không thể truy cập microphone");
      return;
    }

    setConnecting(true);
    setStatus("Đang xin quyền microphone...");

    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });
      streamRef.current = media;

      if (supabase) {
        void supabase
          .from("translation_sessions")
          .insert({ source_language: sourceLanguage, target_language: targetLanguage })
          .select("id")
          .single()
          .then(({ data }) => {
            if (data?.id) sessionIdRef.current = data.id;
          });
      }

      const inputCtx = new AudioContext();
      inputCtxRef.current = inputCtx;
      if (inputCtx.state === "suspended") {
        await inputCtx.resume();
      }

      const outputCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
      outputCtxRef.current = outputCtx;
      if (outputCtx.state === "suspended") {
        await outputCtx.resume();
      }
      nextPlayTimeRef.current = outputCtx.currentTime;

      setStatus("Đang kết nối Gemini Live...");
      await openLiveWebSocket(sourceLanguage, targetLanguage);

      const sourceNode = inputCtx.createMediaStreamSource(media);
      sourceNodeRef.current = sourceNode;

      const processor = inputCtx.createScriptProcessor(1024, 1, 1);
      processorRef.current = processor;

      processor.onaudioprocess = (e) => {
        const activeWs = wsRef.current;
        if (mutedRef.current || !activeWs || activeWs.readyState !== WebSocket.OPEN) return;
        if (
          echoGuardRef.current &&
          (activeSourcesRef.current.size > 0 || performance.now() < aiSpeakingUntilRef.current)
        ) {
          return;
        }
        const inputData = e.inputBuffer.getChannelData(0);
        const pcm16 = downsampleToInt16(inputData, inputCtx.sampleRate, INPUT_SAMPLE_RATE);
        const base64 = int16ToBase64(pcm16);
        activeWs.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                mimeType: `audio/pcm;rate=${INPUT_SAMPLE_RATE}`,
                data: base64,
              },
            },
          })
        );
      };

      const silentGain = inputCtx.createGain();
      silentGain.gain.value = 0;
      sourceNode.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(inputCtx.destination);
    } catch (error) {
      shouldStayLiveRef.current = false;
      await stopSession(false);
      const message = error instanceof Error ? error.message : "Không thể bắt đầu phiên dịch.";
      setStatus("Chưa kết nối");
      setErrorMsg(message);
    }
  }

  async function stopSession(updateStatus = true) {
    shouldStayLiveRef.current = false;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    aiSpeakingUntilRef.current = 0;
    stopPlaybackQueue();

    try {
      processorRef.current?.disconnect();
      processorRef.current = null;
    } catch {
      // ignore
    }
    try {
      sourceNodeRef.current?.disconnect();
      sourceNodeRef.current = null;
    } catch {
      // ignore
    }
    try {
      if (inputCtxRef.current && inputCtxRef.current.state !== "closed") {
        await inputCtxRef.current.close();
      }
      inputCtxRef.current = null;
    } catch {
      // ignore
    }
    try {
      if (outputCtxRef.current && outputCtxRef.current.state !== "closed") {
        await outputCtxRef.current.close();
      }
      outputCtxRef.current = null;
    } catch {
      // ignore
    }
    try {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    } catch {
      // ignore
    }
    try {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.close(1000, "User ended session");
      }
      wsRef.current = null;
    } catch {
      // ignore
    }

    if (supabase && sessionIdRef.current) {
      const closedId = sessionIdRef.current;
      sessionIdRef.current = null;
      void supabase
        .from("translation_sessions")
        .update({ ended_at: new Date().toISOString() })
        .eq("id", closedId);
    }

    if (pendingTranscriptRef.current.trim()) {
      commitVoiceTranscript(pendingTranscriptRef.current);
      pendingTranscriptRef.current = "";
    }

    if (mountedRef.current) {
      setLive(false);
      setConnecting(false);
      setMuted(false);
      setStreamingText("");
      mutedRef.current = false;
      if (updateStatus) setStatus("Đã kết thúc phiên dịch");
    }
  }

  function toggleMute() {
    const nextMuted = !muted;
    mutedRef.current = nextMuted;
    streamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setMuted(nextMuted);
    setStatus(nextMuted ? "Đã tạm tắt microphone" : "Đang lắng nghe hai chiều...");
  }

  const activeModalCode = pickingSide === "source" ? sourceLanguage : targetLanguage;

  return (
    <main className="page">
      <header className="header">
        <div>
          <p className="eyebrow">
            GEMINI LIVE · {supabaseReady ? "SUPABASE SYNC" : "REALTIME WEB"}
          </p>
          <h1 className="title">Talk &amp; Translate</h1>
          <p className="subtitle">Phiên dịch giọng nói &amp; chat hai chiều</p>
        </div>
        <div className={`status-pill ${live ? "live" : ""}`}>
          <span className="status-dot" />
          <span className="status-text">{live ? "LIVE" : connecting ? "CONNECTING" : "READY"}</span>
        </div>
      </header>

      <section className="language-card">
        <button
          type="button"
          className="language-side"
          disabled={live || connecting}
          onClick={() => setPickingSide("source")}
        >
          <span className="caption">BẠN</span>
          <span className="lang-badge">{sourceLangObj.iso}</span>
          <span className="language-name-row">
            {sourceLangObj.label}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
          <span className="language-sub">{sourceLangObj.subLabel}</span>
        </button>

        <button
          type="button"
          className="swap-btn"
          disabled={live || connecting}
          onClick={swapLanguages}
          title="Đổi chiều ngôn ngữ"
          aria-label="Đổi chiều ngôn ngữ"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m16 3 4 4-4 4" />
            <path d="M20 7H4" />
            <path d="m8 21-4-4 4-4" />
            <path d="M4 17h16" />
          </svg>
        </button>

        <button
          type="button"
          className="language-side"
          disabled={live || connecting}
          onClick={() => setPickingSide("target")}
        >
          <span className="caption">ĐỐI PHƯƠNG</span>
          <span className="lang-badge target">{targetLangObj.iso}</span>
          <span className="language-name-row">
            {targetLangObj.label}
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
          <span className="language-sub">{targetLangObj.subLabel}</span>
        </button>
      </section>

      <div className="mode-tabs" role="tablist" aria-label="Chế độ phiên dịch">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "voice"}
          className={`mode-tab ${activeTab === "voice" ? "active" : ""}`}
          onClick={() => setActiveTab("voice")}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          </svg>
          Phiên dịch Voice {live ? "· LIVE" : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "chat"}
          className={`mode-tab ${activeTab === "chat" ? "active" : ""}`}
          onClick={() => setActiveTab("chat")}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          Chat dịch {chatMessages.length > 0 ? `(${chatMessages.length})` : ""}
        </button>
      </div>

      {errorMsg && (
        <div className="error-banner" role="alert">
          <span>{errorMsg}</span>
          <button
            type="button"
            className="error-close"
            onClick={() => setErrorMsg(null)}
            aria-label="Đóng thông báo lỗi"
          >
            ✕
          </button>
        </div>
      )}

      {activeTab === "voice" ? (
        <>
          <section className="instruction-card">
            <div className="instruction-icon">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            </div>
            <div>
              <p className="instruction-title">Tự động nghe &amp; phát qua loa</p>
              <p className="instruction-text">
                Bạn nói {sourceLangObj.label}, AI đọc {targetLangObj.label}. Người kia trả lời, AI đọc lại {sourceLangObj.label}.
              </p>
            </div>
          </section>

          <section className="center">
            <div className="orb-wrap">
              <div className={`orb-ring ${live && !muted ? "active" : ""}`} />
              <div className={`mic-circle ${live && !muted ? "active" : ""} ${muted ? "muted" : ""}`}>
                {muted ? (
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="2" x2="22" y1="2" y2="22" />
                    <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
                    <path d="M5 10v2a7 7 0 0 0 12 5" />
                    <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
                    <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
                    <line x1="12" x2="12" y1="19" y2="22" />
                  </svg>
                ) : live ? (
                  <div className="wave-bars" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                    <span />
                  </div>
                ) : (
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                    <line x1="12" x2="12" y1="19" y2="22" />
                  </svg>
                )}
              </div>
            </div>

            <h2 className="live-title">
              {connecting
                ? "Đang kết nối..."
                : live
                  ? muted
                    ? "Microphone đang tắt"
                    : "Đang lắng nghe"
                  : "Sẵn sàng trò chuyện"}
            </h2>
            <p className="live-status">{status}</p>
            <p className="helper">
              Không cần bấm mỗi lần nói. AI tự nhận biết khi bạn kết thúc câu.
            </p>

            <div className="controls">
              {live ? (
                <>
                  <button
                    type="button"
                    className={`btn-secondary ${muted ? "muted" : ""}`}
                    onClick={toggleMute}
                  >
                    {muted ? "Bật mic" : "Tắt mic"}
                  </button>
                  <button
                    type="button"
                    className={`btn-secondary ${echoGuard ? "active-toggle" : ""}`}
                    onClick={() => setEchoGuard((v) => !v)}
                    title="Tạm ngắt gửi mic khi loa đang đọc bản dịch để tránh vọng âm"
                  >
                    {echoGuard ? "Chống vọng loa: Bật" : "Chống vọng loa: Tắt"}
                  </button>
                  <button type="button" className="btn-stop" onClick={() => void stopSession()}>
                    ■ Kết thúc phiên dịch
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={connecting}
                  onClick={() => void startSession()}
                >
                  {connecting ? "ĐANG KẾT NỐI..." : "BẮT ĐẦU PHIÊN DỊCH"}
                </button>
              )}
            </div>
          </section>

          <div className="history-header">
            <h3 className="history-title">Lịch sử dịch giọng nói</h3>
            <div className="history-actions">
              {voiceTranscripts.length > 0 && (
                <button type="button" className="clear-btn" onClick={() => void clearVoiceHistory()}>
                  Xóa lịch sử
                </button>
              )}
              <span className="history-count">{voiceTranscripts.length} câu</span>
            </div>
          </div>

          <section className="history">
            {streamingText && (
              <article className="transcript-card">
                <div className="transcript-meta">
                  <span className="transcript-label">ĐANG DỊCH TRỰC TIẾP...</span>
                </div>
                <p className="transcript-text">{streamingText}</p>
              </article>
            )}
            {voiceTranscripts.length === 0 && !streamingText ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  </svg>
                </div>
                <p className="empty-title">Chưa có bản dịch giọng nói</p>
                <p className="empty-text">Bản dịch từ micro sẽ hiển thị tại đây (tách biệt với Chat).</p>
              </div>
            ) : (
              voiceTranscripts.map((item) => (
                <article key={item.id} className="transcript-card">
                  <div className="transcript-meta">
                    <span className="transcript-label">
                      VOICE · {sourceLangObj.iso} ⇄ {targetLangObj.iso}
                    </span>
                    <span className="transcript-time">
                      {new Date(item.createdAt).toLocaleTimeString("vi-VN", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <p className="transcript-text">{item.text}</p>
                </article>
              ))
            )}
          </section>
        </>
      ) : (
        <section className="chat-panel">
          <div className="history-header">
            <h3 className="history-title">Chat dịch hai chiều</h3>
            <div className="history-actions">
              <button
                type="button"
                className={`chat-tts-toggle ${chatAutoSpeak ? "on" : ""}`}
                onClick={() => setChatAutoSpeak((v) => !v)}
                title="Tự động đọc bản dịch chat qua loa"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                </svg>
                {chatAutoSpeak ? "Loa chat: Bật" : "Loa chat: Tắt"}
              </button>
              {chatMessages.length > 0 && (
                <button type="button" className="clear-btn" onClick={() => setChatMessages([])}>
                  Xóa chat
                </button>
              )}
              <span className="history-count">{chatMessages.length} tin</span>
            </div>
          </div>

          <div className="history">
            {chatMessages.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                </div>
                <p className="empty-title">Chưa có tin nhắn chat</p>
                <p className="empty-text">
                  Nhập {sourceLangObj.label} hoặc {targetLangObj.label} bên dưới để dịch &amp; bấm loa nghe.
                </p>
              </div>
            ) : (
              chatMessages.map((item) => (
                <article key={item.id} className={`transcript-card ${item.role}`}>
                  <div className="transcript-meta">
                    <span className="transcript-label">
                      {item.role === "user"
                        ? "TIN NHẮN GỐC"
                        : `BẢN DỊCH · ${sourceLangObj.iso} ⇄ ${targetLangObj.iso}`}
                    </span>
                    <span className="transcript-time">
                      {new Date(item.createdAt).toLocaleTimeString("vi-VN", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <p className="transcript-text">{item.text}</p>
                  <div className="transcript-footer">
                    <button
                      type="button"
                      className={`speak-msg-btn ${speakingId === item.id ? "speaking" : ""}`}
                      onClick={() => speakMessage(item.text, item.id)}
                      title={speakingId === item.id ? "Dừng đọc" : "Phát qua loa"}
                      aria-label="Phát qua loa"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                        <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                      </svg>
                      {speakingId === item.id ? "Đang phát..." : "Nghe"}
                    </button>
                  </div>
                </article>
              ))
            )}
            <div ref={chatEndRef} />
          </div>

          <form className="chat-form" onSubmit={(e) => void handleSendChat(e)}>
            <input
              type="text"
              className="chat-input"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={`Nhập ${sourceLangObj.label} hoặc ${targetLangObj.label} để dịch...`}
              disabled={sendingChat}
            />
            <button
              type="submit"
              className="chat-send-btn"
              disabled={sendingChat || !chatInput.trim()}
              aria-label="Gửi tin nhắn dịch"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                <path d="m22 2-7 20-4-9-9-4Z" />
                <path d="M22 2 11 13" />
              </svg>
            </button>
          </form>
        </section>
      )}

      <footer className="footer">
        <span className="footer-text">VOICE REALTIME</span>
        <span className="footer-dot" />
        <span className="footer-text">CHAT 2 CHIỀU</span>
        <span className="footer-dot" />
        <span className="footer-text">VERCEL + SUPABASE</span>
      </footer>

      {pickingSide && (
        <div className="modal-backdrop" onClick={() => setPickingSide(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 className="modal-title">
              {pickingSide === "source" ? "Chọn ngôn ngữ của bạn" : "Chọn ngôn ngữ đối phương"}
            </h3>
            <div className="modal-list">
              {LANGUAGES.map((item) => (
                <button
                  key={item.code}
                  type="button"
                  className={`language-option ${activeModalCode === item.code ? "active" : ""}`}
                  onClick={() => selectLanguage(item.code)}
                >
                  <span className="option-badge">{item.iso}</span>
                  <span className="option-info">
                    <span className="option-label">{item.label}</span>
                    <span className="option-sub">{item.subLabel}</span>
                  </span>
                  {activeModalCode === item.code && <span className="option-check">✓</span>}
                </button>
              ))}
            </div>
            <button type="button" className="modal-close" onClick={() => setPickingSide(null)}>
              Đóng
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
