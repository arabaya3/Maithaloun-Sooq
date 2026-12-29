"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";

import {
  MAX_RECORDING_MS,
  MIN_RECORDING_BYTES,
  voiceMessages,
  voiceReducer,
} from "../domain/voice-state";
import {
  documentLocale,
  getRecognitionConstructor,
  recognitionMessages,
  startRecognition,
  type RecognitionSession,
} from "./speech-recognition";

const MAX_UPLOAD_BYTES = 4_000_000;

/**
 * Voice input for the assistant composer. Prefers in-browser speech
 * recognition (live interim text); falls back to recording and server
 * transcription when the browser has no Web Speech support.
 */
export function useVoiceRecorder(
  onTranscript: (transcript: string) => void,
  onInterim?: (transcript: string) => void,
) {
  const [state, dispatch] = useReducer(voiceReducer, { name: "idle" });
  const onTranscriptRef = useRef(onTranscript);
  const onInterimRef = useRef(onInterim);
  useEffect(() => {
    onTranscriptRef.current = onTranscript;
    onInterimRef.current = onInterim;
  }, [onTranscript, onInterim]);
  const sessionRef = useRef<RecognitionSession | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const discardRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  const release = useCallback(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
  }, []);

  const transcribe = useCallback(async (blob: Blob) => {
    if (blob.size < MIN_RECORDING_BYTES) {
      dispatch({ type: "failed", message: voiceMessages.empty });
      return;
    }
    if (blob.size > MAX_UPLOAD_BYTES) {
      dispatch({ type: "failed", message: voiceMessages.tooLarge });
      return;
    }
    abortRef.current = new AbortController();
    try {
      const response = await fetch("/admin/api/voice/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: blob,
        signal: abortRef.current.signal,
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        transcript?: string;
        message?: string;
      };
      if (!response.ok || !body.ok) {
        dispatch({
          type: "failed",
          message:
            body.message ??
            (response.status === 429
              ? "طلبات تسجيل كثيرة. انتظري قليلاً."
              : "تعذّر تحويل الصوت إلى نص. أعيدي المحاولة أو اكتبي الطلب."),
        });
        return;
      }
      const transcript = (body.transcript ?? "").trim();
      dispatch({ type: "transcribed", transcript });
      // The text goes into the editable composer; nothing is sent until the person sends it.
      if (transcript) {
        onTranscriptRef.current(transcript);
        dispatch({ type: "reset" });
      }
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
      dispatch({
        type: "failed",
        message: navigator.onLine
          ? "تعذّر الوصول إلى الخادم. أعيدي المحاولة."
          : "لا يوجد اتصال بالإنترنت.",
      });
    }
  }, []);

  const stop = useCallback(() => {
    if (sessionRef.current) {
      dispatch({ type: "stop" });
      sessionRef.current.stop();
      return;
    }
    const recorder = recorderRef.current;
    if (recorder?.state === "recording") {
      dispatch({ type: "stop" });
      recorder.stop();
    }
  }, []);

  // Permission is requested only here, after the person taps the microphone.
  const start = useCallback(async () => {
    const Recognition = getRecognitionConstructor();
    if (Recognition) {
      // A tap is never swallowed: drop any leftover session and start fresh.
      sessionRef.current?.abort();
      sessionRef.current = null;
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      dispatch({ type: "start" });
      dispatch({ type: "granted", at: Date.now() });
      let session: RecognitionSession | null = null;
      const settle = () => {
        if (sessionRef.current === session) sessionRef.current = null;
        if (timerRef.current) window.clearTimeout(timerRef.current);
        timerRef.current = null;
      };
      // start() runs synchronously inside the tap (iOS Safari requires it).
      session = startRecognition(Recognition, documentLocale(), {
        onInterim: (text) => onInterimRef.current?.(text),
        onFinal: (text) => {
          settle();
          dispatch({ type: "stop" });
          if (!text) {
            dispatch({
              type: "failed",
              message: recognitionMessages["no-speech"],
            });
            return;
          }
          dispatch({ type: "transcribed", transcript: text });
          onTranscriptRef.current(text);
          dispatch({ type: "reset" });
        },
        onError: (failure, heard) => {
          settle();
          if (heard) onTranscriptRef.current(heard);
          dispatch({ type: "failed", message: recognitionMessages[failure] });
        },
      });
      // The session may already have ended synchronously (start() threw).
      if (session.done) return;
      sessionRef.current = session;
      const active = session;
      timerRef.current = window.setTimeout(
        () => active.stop(),
        MAX_RECORDING_MS,
      );
      return;
    }
    if (
      typeof window === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      dispatch({ type: "unsupported" });
      return;
    }
    dispatch({ type: "start" });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      dispatch({ type: "denied" });
      return;
    }
    streamRef.current = stream;
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    discardRef.current = false;
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      release();
      recorderRef.current = null;
      if (discardRef.current) return;
      void transcribe(new Blob(chunks, { type: recorder.mimeType }));
    };
    recorderRef.current = recorder;
    recorder.start();
    dispatch({ type: "granted", at: Date.now() });
    timerRef.current = window.setTimeout(stop, MAX_RECORDING_MS);
  }, [release, stop, transcribe]);

  const cancel = useCallback(() => {
    sessionRef.current?.abort();
    sessionRef.current = null;
    discardRef.current = true;
    abortRef.current?.abort();
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    release();
    dispatch({ type: "cancel" });
  }, [release]);

  const reset = useCallback(() => dispatch({ type: "reset" }), []);

  // The microphone never stays open in the background or after the panel closes.
  useEffect(() => {
    const onHidden = () => {
      if (document.hidden) cancel();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      sessionRef.current?.abort();
      sessionRef.current = null;
      discardRef.current = true;
      abortRef.current?.abort();
      if (recorderRef.current?.state === "recording")
        recorderRef.current.stop();
      release();
    };
  }, [cancel, release]);

  return { state, start, stop, cancel, reset };
}
