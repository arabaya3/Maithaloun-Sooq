import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useVoiceRecorder } from "./use-voice-recorder";

type Handler = ((event?: unknown) => void) | null;

class MockRecognition {
  static instances: MockRecognition[] = [];
  static throwOnStart = false;
  lang = "";
  interimResults = false;
  continuous = false;
  onresult: Handler = null;
  onerror: Handler = null;
  onend: Handler = null;
  constructor() {
    MockRecognition.instances.push(this);
  }
  start() {
    if (MockRecognition.throwOnStart) throw new Error("InvalidStateError");
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onerror?.({ error: "aborted" });
    this.onend?.();
  }
  say(text: string) {
    this.onresult?.({ results: [{ 0: { transcript: text }, length: 1 }] });
  }
}

const last = () => MockRecognition.instances.at(-1)!;

describe("useVoiceRecorder with browser speech recognition", () => {
  beforeEach(() => {
    MockRecognition.instances = [];
    MockRecognition.throwOnStart = false;
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition =
      MockRecognition;
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  });

  it("records again on every tap: success, no-speech, cancel, network error, success", () => {
    const onTranscript = vi.fn();
    const { result } = renderHook(() => useVoiceRecorder(onTranscript));

    // 1: speak then tap stop.
    act(() => void result.current.start());
    expect(result.current.state.name).toBe("listening");
    act(() => last().say("واحد"));
    act(() => result.current.stop());
    expect(result.current.state.name).toBe("idle");

    // 2: browser ends on silence with nothing heard.
    act(() => void result.current.start());
    expect(result.current.state.name).toBe("listening");
    act(() => {
      last().onerror?.({ error: "no-speech" });
      last().onend?.();
    });
    expect(result.current.state.name).toBe("failed");

    // 3: owner cancels mid-way.
    act(() => void result.current.start());
    expect(result.current.state.name).toBe("listening");
    act(() => result.current.cancel());
    expect(result.current.state.name).toBe("idle");

    // 4: network error.
    act(() => void result.current.start());
    act(() => {
      last().onerror?.({ error: "network" });
      last().onend?.();
    });
    expect(result.current.state.name).toBe("failed");

    // 5: works again.
    act(() => void result.current.start());
    expect(result.current.state.name).toBe("listening");
    act(() => last().say("خمسة"));
    act(() => last().onend?.());
    expect(result.current.state.name).toBe("idle");

    expect(MockRecognition.instances).toHaveLength(5);
    expect(onTranscript.mock.calls.map((c) => c[0])).toEqual(["واحد", "خمسة"]);
  });

  it("is not locked forever when start() throws synchronously", () => {
    const { result } = renderHook(() => useVoiceRecorder(vi.fn()));
    MockRecognition.throwOnStart = true;
    act(() => void result.current.start());
    expect(result.current.state.name).toBe("failed");
    MockRecognition.throwOnStart = false;
    act(() => void result.current.start());
    expect(result.current.state.name).toBe("listening");
    expect(MockRecognition.instances).toHaveLength(2);
  });

  it("recovers when the browser never fires end after stop", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useVoiceRecorder(vi.fn()));
    act(() => void result.current.start());
    last().stop = () => {};
    act(() => last().say("مرحبا"));
    act(() => result.current.stop());
    expect(result.current.state.name).toBe("transcribing");
    act(() => vi.advanceTimersByTime(3_000));
    expect(result.current.state.name).toBe("idle");
    act(() => void result.current.start());
    expect(result.current.state.name).toBe("listening");
    vi.useRealTimers();
  });
});
