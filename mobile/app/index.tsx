import React, { useEffect, useRef, useState } from "react";
import {
  Alert, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View,
} from "react-native";
import {
  RTCPeerConnection, RTCSessionDescription, mediaDevices,
  MediaStream, MediaStreamTrack,
} from "react-native-webrtc";
import InCallManager from "react-native-incall-manager";

type Language = { code: string; label: string; flag: string };
type Transcript = { id: string; text: string; createdAt: number };

const LANGUAGES: Language[] = [
  { code: "en", label: "English", flag: "🇬🇧" },
  { code: "ja", label: "日本語", flag: "🇯🇵" },
  { code: "ko", label: "한국어", flag: "🇰🇷" },
  { code: "zh", label: "中文", flag: "🇨🇳" },
  { code: "fr", label: "Français", flag: "🇫🇷" },
  { code: "th", label: "ไทย", flag: "🇹🇭" },
  { code: "es", label: "Español", flag: "🇪🇸" },
  { code: "de", label: "Deutsch", flag: "🇩🇪" },
  { code: "it", label: "Italiano", flag: "🇮🇹" },
  { code: "pt", label: "Português", flag: "🇵🇹" },
];

const API_URL = (process.env.EXPO_PUBLIC_API_URL || "http://192.168.1.20:4000").replace(/\/$/, "");

export default function TranslatorScreen() {
  const [targetLanguage, setTargetLanguage] = useState("en");
  const [selecting, setSelecting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [live, setLive] = useState(false);
  const [status, setStatus] = useState("Sẵn sàng phiên dịch");
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const channelRef = useRef<any>(null);
  const mountedRef = useRef(true);

  const selected = LANGUAGES.find((item) => item.code === targetLanguage) || LANGUAGES[0];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void stopSession(false);
    };
  }, []);

  function addTranscript(text: string) {
    const clean = text.trim();
    if (!clean || !mountedRef.current) return;
    setTranscripts((current) => [
      { id: `${Date.now()}-${Math.random()}`, text: clean, createdAt: Date.now() },
      ...current,
    ].slice(0, 40));
  }

  function handleRealtimeEvent(raw: string) {
    try {
      const event = JSON.parse(raw);
      if (event.type === "error") {
        const message = event.error?.message || "Lỗi phiên âm thanh.";
        setStatus(message);
        return;
      }
      if (event.type === "input_audio_buffer.speech_started") {
        setStatus("Đang nghe người nói...");
      }
      if (event.type === "input_audio_buffer.speech_stopped") {
        setStatus("Đã nghe xong · AI đang dịch...");
      }
      if (
        event.type === "response.audio_transcript.done" ||
        event.type === "response.output_audio_transcript.done"
      ) {
        addTranscript(event.transcript || event.text || "");
        setStatus("Đang mở microphone · Sẵn sàng lượt tiếp theo");
      }
      if (event.type === "response.done") {
        setStatus("Đang lắng nghe hai chiều...");
      }
    } catch {
      // Ignore non-JSON data channel messages.
    }
  }

  async function waitForIceGathering(pc: RTCPeerConnection) {
    if (pc.iceGatheringState === "complete") return;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Hết thời gian thu thập kết nối WebRTC.")), 12000);
      const check = () => {
        if (pc.iceGatheringState === "complete") {
          clearTimeout(timeout);
          pc.removeEventListener("icegatheringstatechange", check);
          resolve();
        }
      };
      pc.addEventListener("icegatheringstatechange", check);
      check();
    });
  }

  async function startSession() {
    if (connecting || live) return;
    setConnecting(true);
    setStatus("Đang xin quyền microphone...");
    try {
      const media = await mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        } as any,
        video: false,
      });
      streamRef.current = media;

      // Route the translated voice to the phone's loudspeaker.
      InCallManager.start({ media: "audio" });
      InCallManager.setForceSpeakerphoneOn(true);
      InCallManager.setSpeakerphoneOn(true);

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      pcRef.current = pc;

      media.getTracks().forEach((track: MediaStreamTrack) => pc.addTrack(track, media));

      pc.addEventListener("connectionstatechange", () => {
        if (!mountedRef.current) return;
        if (pc.connectionState === "connected") {
          setLive(true);
          setConnecting(false);
          setStatus("Đang lắng nghe hai chiều...");
        } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          setStatus("Kết nối bị gián đoạn. Hãy thử kết nối lại.");
        }
      });

      pc.addEventListener("track", (_event: any) => {
        // Remote audio is rendered by the native WebRTC audio session.
        setStatus("Đã kết nối · Đang phát bản dịch qua loa");
      });

      const channel = pc.createDataChannel("oai-events");
      channelRef.current = channel;
      channel.onmessage = (event: any) => handleRealtimeEvent(event.data);
      channel.onopen = () => setStatus("Đã kết nối · Hãy bắt đầu nói");
      channel.onerror = () => setStatus("Kênh dữ liệu gặp lỗi.");

      setStatus("Đang tạo kết nối phiên dịch...");
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc);

      const tokenResponse = await fetch(`${API_URL}/api/realtime/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetLanguage }),
      });
      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok || !tokenData.value) {
        throw new Error(tokenData.error || "Backend không tạo được phiên dịch.");
      }

      const sdpResponse = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenData.value}`,
          "Content-Type": "application/sdp",
        },
        body: pc.localDescription?.sdp || offer.sdp || "",
      });
      const answerSdp = await sdpResponse.text();
      if (!sdpResponse.ok) {
        throw new Error(answerSdp || "Không thể kết nối OpenAI Realtime.");
      }

      await pc.setRemoteDescription(new RTCSessionDescription({
        type: "answer",
        sdp: answerSdp,
      }));

      // Connection state can become connected shortly after remote SDP is applied.
      setStatus("Đang hoàn tất kết nối âm thanh...");
    } catch (error) {
      await stopSession(false);
      const message = error instanceof Error ? error.message : "Không thể bắt đầu phiên dịch.";
      setStatus("Chưa kết nối");
      Alert.alert("Không thể bắt đầu phiên dịch", message);
    } finally {
      if (mountedRef.current) setConnecting(false);
    }
  }

  async function stopSession(updateStatus = true) {
    try {
      channelRef.current?.close();
      channelRef.current = null;
    } catch {}
    try {
      pcRef.current?.close();
      pcRef.current = null;
    } catch {}
    try {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    } catch {}
    try {
      InCallManager.setForceSpeakerphoneOn(false);
      InCallManager.stop();
    } catch {}
    if (mountedRef.current) {
      setLive(false);
      setConnecting(false);
      if (updateStatus) setStatus("Đã kết thúc phiên dịch");
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.page}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>AI POWERED · REALTIME</Text>
            <Text style={styles.title}>Talk & Translate</Text>
            <Text style={styles.subtitle}>Phiên dịch hội thoại hai chiều</Text>
          </View>
          <View style={[styles.statusPill, live && styles.statusLive]}>
            <View style={[styles.statusDot, live && styles.dotLive]} />
            <Text style={styles.statusText}>{live ? "LIVE" : connecting ? "CONNECTING" : "READY"}</Text>
          </View>
        </View>

        <View style={styles.languageCard}>
          <View style={styles.languageSide}>
            <Text style={styles.caption}>BẠN</Text>
            <Text style={styles.flag}>🇻🇳</Text>
            <Text style={styles.languageName}>Tiếng Việt</Text>
          </View>
          <View style={styles.exchange}>
            <Text style={styles.exchangeText}>⇄</Text>
            <Text style={styles.exchangeCaption}>2 CHIỀU</Text>
          </View>
          <Pressable style={styles.languageSide} onPress={() => !live && !connecting && setSelecting(true)}>
            <Text style={styles.caption}>ĐỐI PHƯƠNG</Text>
            <Text style={styles.flag}>{selected.flag}</Text>
            <Text style={styles.languageName}>{selected.label}⌄</Text>
          </Pressable>
        </View>

        <View style={styles.instructionCard}>
          <View style={styles.instructionIcon}><Text style={styles.instructionEmoji}>🔊</Text></View>
          <View style={{ flex: 1 }}>
            <Text style={styles.instructionTitle}>Tự động nghe & phát qua loa</Text>
            <Text style={styles.instructionText}>Bạn nói tiếng Việt, AI đọc {selected.label}. Người kia trả lời, AI đọc lại tiếng Việt.</Text>
          </View>
        </View>

        <View style={styles.center}>
          <View style={[styles.ring, live && styles.ringActive]}>
            <View style={[styles.micCircle, live && styles.micCircleActive]}>
              <Text style={styles.micGlyph}>{live ? "〰" : "🎙"}</Text>
            </View>
          </View>
          <Text style={styles.liveTitle}>
            {connecting ? "Đang kết nối..." : live ? "Đang lắng nghe" : "Sẵn sàng trò chuyện"}
          </Text>
          <Text style={styles.liveStatus}>{status}</Text>
          <Text style={styles.helper}>Không cần bấm mỗi lần nói. AI tự nhận biết khi bạn kết thúc câu.</Text>
          {live ? (
            <Pressable style={styles.stopButton} onPress={() => void stopSession()}>
              <Text style={styles.stopButtonText}>■  Kết thúc phiên dịch</Text>
            </Pressable>
          ) : (
            <Pressable style={[styles.startButton, connecting && styles.disabledButton]} disabled={connecting} onPress={() => void startSession()}>
              <Text style={styles.startButtonText}>{connecting ? "ĐANG KẾT NỐI..." : "BẮT ĐẦU PHIÊN DỊCH"}</Text>
            </Pressable>
          )}
        </View>

        <View style={styles.historyHeader}>
          <Text style={styles.historyTitle}>Bản dịch gần đây</Text>
          <Text style={styles.historyCount}>{transcripts.length} câu</Text>
        </View>
        <ScrollView style={styles.history} contentContainerStyle={{ paddingBottom: 16 }}>
          {transcripts.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyIcon}>💬</Text>
              <Text style={styles.emptyTitle}>Chưa có nội dung</Text>
              <Text style={styles.emptyText}>Bản dịch AI đọc ra sẽ xuất hiện ở đây.</Text>
            </View>
          ) : transcripts.map((item) => (
            <View key={item.id} style={styles.transcriptCard}>
              <Text style={styles.transcriptLabel}>AI ĐÃ PHIÊN DỊCH</Text>
              <Text style={styles.transcriptText}>{item.text}</Text>
            </View>
          ))}
        </ScrollView>

        <View style={styles.footer}>
          <Text style={styles.footerText}>MICROPHONE TỰ ĐỘNG</Text>
          <View style={styles.footerDivider} />
          <Text style={styles.footerText}>LOA ĐIỆN THOẠI</Text>
          <View style={styles.footerDivider} />
          <Text style={styles.footerText}>AI REALTIME</Text>
        </View>
      </View>

      {selecting && (
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Chọn ngôn ngữ đối phương</Text>
            <ScrollView style={{ maxHeight: 380 }}>
              {LANGUAGES.map((item) => (
                <Pressable
                  key={item.code}
                  style={[styles.languageOption, targetLanguage === item.code && styles.languageOptionActive]}
                  onPress={() => { setTargetLanguage(item.code); setSelecting(false); }}
                >
                  <Text style={styles.optionFlag}>{item.flag}</Text>
                  <Text style={styles.optionLabel}>{item.label}</Text>
                  {targetLanguage === item.code && <Text style={styles.optionCheck}>✓</Text>}
                </Pressable>
              ))}
            </ScrollView>
            <Pressable style={styles.modalClose} onPress={() => setSelecting(false)}>
              <Text style={styles.modalCloseText}>Đóng</Text>
            </Pressable>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0B1020" },
  page: { flex: 1, paddingHorizontal: 20, paddingTop: 12 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 22 },
  eyebrow: { color: "#8B9BC0", fontSize: 10, letterSpacing: 2, fontWeight: "800" },
  title: { color: "#F7F8FF", fontSize: 27, fontWeight: "800", marginTop: 5 },
  subtitle: { color: "#8E9AB6", fontSize: 12, marginTop: 3 },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 20, backgroundColor: "#202A42" },
  statusLive: { backgroundColor: "#153A36" },
  statusDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#F5B84B" },
  dotLive: { backgroundColor: "#55E0AE" },
  statusText: { color: "#D5DDF0", fontSize: 9, fontWeight: "800", letterSpacing: 1 },
  languageCard: { backgroundColor: "#17223A", borderColor: "#293754", borderWidth: 1, borderRadius: 20, padding: 17, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  languageSide: { flex: 1, alignItems: "center", gap: 6 },
  caption: { color: "#8292B5", fontSize: 9, fontWeight: "800", letterSpacing: 1.2 },
  flag: { fontSize: 31, marginTop: 3 },
  languageName: { color: "#F0F3FF", fontSize: 13, fontWeight: "700" },
  exchange: { alignItems: "center", paddingHorizontal: 10 },
  exchangeText: { color: "#90A7FF", fontSize: 27, fontWeight: "300" },
  exchangeCaption: { color: "#8292B5", fontSize: 8, fontWeight: "800" },
  instructionCard: { marginTop: 14, padding: 14, borderRadius: 16, backgroundColor: "#131D32", flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderColor: "#202E49" },
  instructionIcon: { width: 42, height: 42, borderRadius: 13, backgroundColor: "#26345A", alignItems: "center", justifyContent: "center" },
  instructionEmoji: { fontSize: 20 },
  instructionTitle: { color: "#E9EDFA", fontSize: 12, fontWeight: "800" },
  instructionText: { color: "#9AA8C5", fontSize: 11, lineHeight: 16, marginTop: 4 },
  center: { alignItems: "center", paddingTop: 25, paddingBottom: 20 },
  ring: { width: 132, height: 132, borderRadius: 66, borderWidth: 1, borderColor: "#33456D", alignItems: "center", justifyContent: "center", backgroundColor: "#141F37" },
  ringActive: { borderColor: "#6B83FF", backgroundColor: "#1A2850" },
  micCircle: { width: 94, height: 94, borderRadius: 47, backgroundColor: "#536CF0", alignItems: "center", justifyContent: "center", shadowColor: "#536CF0", shadowOpacity: 0.3, shadowRadius: 18, elevation: 8 },
  micCircleActive: { backgroundColor: "#6B7FFF" },
  micGlyph: { color: "#FFFFFF", fontSize: 38, fontWeight: "700" },
  liveTitle: { color: "#F6F7FF", fontSize: 19, fontWeight: "800", marginTop: 17 },
  liveStatus: { color: "#8FA0C1", fontSize: 11, marginTop: 6, textAlign: "center", minHeight: 16 },
  helper: { color: "#7585A7", fontSize: 10, textAlign: "center", marginTop: 8, maxWidth: 280, lineHeight: 15 },
  startButton: { marginTop: 17, paddingHorizontal: 26, paddingVertical: 15, borderRadius: 30, backgroundColor: "#637BFF", minWidth: 230, alignItems: "center" },
  disabledButton: { opacity: 0.5 },
  startButtonText: { color: "#FFFFFF", fontSize: 11, fontWeight: "900", letterSpacing: 1 },
  stopButton: { marginTop: 17, paddingHorizontal: 26, paddingVertical: 15, borderRadius: 30, backgroundColor: "#422637", borderWidth: 1, borderColor: "#79415B" },
  stopButtonText: { color: "#FFD7E5", fontSize: 11, fontWeight: "900" },
  historyHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 2, marginBottom: 10 },
  historyTitle: { color: "#E6EAF8", fontSize: 13, fontWeight: "800" },
  historyCount: { color: "#7E8DAD", fontSize: 10 },
  history: { flex: 1 },
  emptyState: { borderRadius: 16, borderWidth: 1, borderColor: "#202E49", borderStyle: "dashed", alignItems: "center", padding: 18 },
  emptyIcon: { fontSize: 23 },
  emptyTitle: { color: "#CBD4EA", fontSize: 12, fontWeight: "700", marginTop: 7 },
  emptyText: { color: "#7585A7", fontSize: 10, marginTop: 4 },
  transcriptCard: { padding: 13, borderRadius: 14, backgroundColor: "#17233A", borderWidth: 1, borderColor: "#283754", marginBottom: 8 },
  transcriptLabel: { color: "#7E91BD", fontSize: 8, fontWeight: "900", letterSpacing: 1 },
  transcriptText: { color: "#F0F3FF", fontSize: 14, lineHeight: 21, marginTop: 7 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, paddingVertical: 12 },
  footerText: { color: "#7182A5", fontSize: 8, fontWeight: "800", letterSpacing: 0.5 },
  footerDivider: { width: 3, height: 3, borderRadius: 2, backgroundColor: "#465575" },
  modalBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "center", padding: 24 },
  modalCard: { backgroundColor: "#17223A", borderRadius: 20, padding: 18, borderWidth: 1, borderColor: "#34415D" },
  modalTitle: { color: "#FFFFFF", fontSize: 17, fontWeight: "800", marginBottom: 12 },
  languageOption: { flexDirection: "row", alignItems: "center", paddingVertical: 13, paddingHorizontal: 10, borderRadius: 12 },
  languageOptionActive: { backgroundColor: "#29395D" },
  optionFlag: { fontSize: 21, width: 38 },
  optionLabel: { color: "#E9EDFA", fontSize: 14, flex: 1 },
  optionCheck: { color: "#79E2B8", fontSize: 18, fontWeight: "900" },
  modalClose: { alignItems: "center", paddingVertical: 13, marginTop: 8, borderRadius: 12, backgroundColor: "#263451" },
  modalCloseText: { color: "#FFFFFF", fontWeight: "700" },
});
