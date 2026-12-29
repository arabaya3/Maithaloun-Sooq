import { describe, expect, it, vi } from "vitest";

import {
  getRecognitionConstructor,
  recognitionLanguages,
  startRecognition,
  type RecognitionLike,
} from "./speech-recognition";

class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  lang = "";
  interimResults = false;
  continuous = true;
  maxAlternatives = 0;
  onresult: RecognitionLike["onresult"] = null;
  onerror: RecognitionLike["onerror"] = null;
  onend: RecognitionLike["onend"] = null;
  started = false;
  aborted = false;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.aborted = true;
    this.onerror?.({ error: "aborted" });
    this.onend?.();
  }
  say(...parts: string[]) {
    this.onresult?.({
      results: parts.map((transcript) => ({ 0: { transcript }, length: 1 })),
    });
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.();
  }
}

function setup(locale = "ar") {
  FakeRecognition.instances = [];
  const handlers = {
    onInterim: vi.fn(),
    onFinal: vi.fn(),
    onError: vi.fn(),
  };
  const session = startRecognition(FakeRecognition, locale, handlers);
  return { handlers, session, rec: () => FakeRecognition.instances.at(-1)! };
}

describe("getRecognitionConstructor", () => {
  it("finds standard and webkit constructors, or none", () => {
    expect(getRecognitionConstructor({ SpeechRecognition: FakeRecognition })).toBe(
      FakeRecognition,
    );
    expect(
      getRecognitionConstructor({ webkitSpeechRecognition: FakeRecognition }),
    ).toBe(FakeRecognition);
    expect(getRecognitionConstructor({})).toBeNull();
    expect(getRecognitionConstructor(undefined)).toBeNull();
  });
});

describe("recognitionLanguages", () => {
  it("uses Arabic with regional fallbacks, English for en", () => {
    expect(recognitionLanguages("ar")).toEqual(["ar", "ar-JO", "ar-PS"]);
    expect(recognitionLanguages(undefined)[0]).toBe("ar");
    expect(recognitionLanguages("en")).toEqual(["en-US"]);
  });
});

describe("startRecognition", () => {
  it("configures interim, single-utterance Arabic recognition", () => {
    const { rec } = setup();
    expect(rec().lang).toBe("ar");
    expect(rec().interimResults).toBe(true);
    expect(rec().continuous).toBe(false);
    expect(rec().started).toBe(true);
  });

  it("streams interim text and delivers the final transcript on end", () => {
    const { handlers, rec } = setup();
    rec().say("بعت لأحمد");
    rec().say("بعت لأحمد", " عبوتين جلي");
    expect(handlers.onInterim).toHaveBeenLastCalledWith("بعت لأحمد عبوتين جلي");
    rec().stop();
    expect(handlers.onFinal).toHaveBeenCalledWith("بعت لأحمد عبوتين جلي");
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it("reports permission denied", () => {
    const { handlers, rec } = setup();
    rec().fail("not-allowed");
    expect(handlers.onError).toHaveBeenCalledWith("denied", "");
    expect(handlers.onFinal).not.toHaveBeenCalled();
  });

  it("reports no speech, but keeps words already heard", () => {
    const first = setup();
    first.rec().fail("no-speech");
    expect(first.handlers.onError).toHaveBeenCalledWith("no-speech", "");

    const second = setup();
    second.rec().say("كم ربحت");
    second.rec().fail("no-speech");
    expect(second.handlers.onFinal).toHaveBeenCalledWith("كم ربحت");
  });

  it("falls back to the next Arabic locale when one is unsupported", () => {
    const { handlers, rec } = setup();
    rec().fail("language-not-supported");
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(rec().lang).toBe("ar-JO");
    rec().say("مرحبا");
    rec().stop();
    expect(handlers.onFinal).toHaveBeenCalledWith("مرحبا");
  });

  it("abort drops everything silently", () => {
    const { handlers, session, rec } = setup();
    rec().say("شيء");
    session.abort();
    expect(rec().aborted).toBe(true);
    expect(handlers.onFinal).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it("never throws when the browser start fails", () => {
    class Broken extends FakeRecognition {
      start() {
        throw new Error("InvalidStateError");
      }
    }
    const onError = vi.fn();
    expect(() =>
      startRecognition(Broken, "ar", { onFinal: vi.fn(), onError }),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledWith("failed", "");
  });
});
