/**
 * Thin wrapper over the browser Web Speech API (SpeechRecognition /
 * webkitSpeechRecognition). Speech-to-text runs in the browser; the text then
 * flows through the normal Claude interpretation path.
 */

export interface RecognitionResultLike {
  readonly isFinal?: boolean;
  readonly [index: number]: { readonly transcript: string } | undefined;
  readonly length: number;
}

export interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives?: number;
  onresult:
    | ((event: { results: ArrayLike<RecognitionResultLike> }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type RecognitionConstructor = new () => RecognitionLike;

export type RecognitionFailure = "denied" | "no-speech" | "network" | "failed";

export const recognitionMessages: Record<RecognitionFailure, string> = {
  denied: "لم يُسمح باستخدام الميكروفون. فعّليه من إعدادات المتصفح أو اكتبي.",
  "no-speech": "لم ألتقط كلاماً. أعيدي المحاولة أو اكتبي.",
  network: "تعذّر الاستماع بسبب الاتصال. أعيدي المحاولة أو اكتبي.",
  failed: "تعذّر الاستماع. اكتبي العملية في الخانة.",
};

export function getRecognitionConstructor(
  scope: unknown = typeof window === "undefined" ? undefined : window,
): RecognitionConstructor | null {
  if (!scope || typeof scope !== "object") return null;
  const record = scope as Record<string, unknown>;
  const ctor = record.SpeechRecognition ?? record.webkitSpeechRecognition;
  return typeof ctor === "function" ? (ctor as RecognitionConstructor) : null;
}

export function recognitionLanguages(locale: string | undefined): string[] {
  return locale?.toLowerCase().startsWith("en")
    ? ["en-US"]
    : ["ar", "ar-JO", "ar-PS"];
}

export function documentLocale(): string | undefined {
  return typeof document === "undefined"
    ? undefined
    : document.documentElement.lang || undefined;
}

function classify(error: string | undefined): RecognitionFailure {
  switch (error) {
    case "not-allowed":
    case "service-not-allowed":
    case "audio-capture":
      return "denied";
    case "no-speech":
      return "no-speech";
    case "network":
      return "network";
    default:
      return "failed";
  }
}

export interface RecognitionHandlers {
  /** Live text while the person speaks (final + interim so far). */
  onInterim?: (text: string) => void;
  /** Recognition ended normally; text may be empty. */
  onFinal: (text: string) => void;
  onError: (failure: RecognitionFailure, heard: string) => void;
}

export interface RecognitionSession {
  /** Stop listening and deliver what was heard. */
  stop: () => void;
  /** Stop listening and drop everything. */
  abort: () => void;
  /** True once the session has ended (delivered, failed or aborted). */
  readonly done: boolean;
}

/** How long to wait for `end` after stop() before forcing the session to end. */
export const STOP_WATCHDOG_MS = 2_500;

/**
 * Starts one recognition session. Stops by itself on silence
 * (continuous = false) or when `stop` is called. Falls back through the
 * language list when the browser rejects a language. Never throws.
 */
export function startRecognition(
  Recognition: RecognitionConstructor,
  locale: string | undefined,
  handlers: RecognitionHandlers,
): RecognitionSession {
  const languages = recognitionLanguages(locale);
  let languageIndex = 0;
  let current: RecognitionLike | null = null;
  let heard = "";
  let done = false;
  let failure: RecognitionFailure | null = null;
  let retrying = false;
  let watchdog: ReturnType<typeof setTimeout> | null = null;

  const finish = () => {
    if (done) return;
    done = true;
    if (watchdog) clearTimeout(watchdog);
    watchdog = null;
    // Detach the old recognizer so a late event can never reach a new session.
    const old = current;
    current = null;
    if (old) {
      old.onresult = null;
      old.onerror = null;
      old.onend = null;
    }
    if (failure && !(failure === "no-speech" && heard)) {
      handlers.onError(failure, heard);
    } else {
      handlers.onFinal(heard.trim());
    }
  };

  const begin = () => {
    let recognition: RecognitionLike;
    try {
      recognition = new Recognition();
      recognition.lang = languages[languageIndex] ?? languages[0];
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;
    } catch {
      failure = "failed";
      finish();
      return;
    }
    current = recognition;
    recognition.onresult = (event) => {
      heard = Array.from(event.results)
        .map((result) => result[0]?.transcript ?? "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      handlers.onInterim?.(heard);
    };
    recognition.onerror = (event) => {
      if (
        event.error === "language-not-supported" &&
        languageIndex < languages.length - 1
      ) {
        languageIndex += 1;
        retrying = true;
        return;
      }
      if (event.error === "aborted") return;
      failure = classify(event.error);
    };
    recognition.onend = () => {
      if (current !== recognition) return;
      if (retrying && !done) {
        retrying = false;
        begin();
        return;
      }
      finish();
    };
    try {
      recognition.start();
    } catch {
      failure = "failed";
      finish();
    }
  };

  begin();

  return {
    stop: () => {
      if (done) return;
      const recognition = current;
      try {
        recognition?.stop();
      } catch {
        finish();
        return;
      }
      // Some mobile browsers never fire `end` after stop(); never stay stuck.
      if (!done && !watchdog) {
        watchdog = setTimeout(() => {
          watchdog = null;
          if (done) return;
          try {
            recognition?.abort();
          } catch {
            // Nothing to release.
          }
          finish();
        }, STOP_WATCHDOG_MS);
      }
    },
    abort: () => {
      if (done) return;
      done = true;
      if (watchdog) clearTimeout(watchdog);
      watchdog = null;
      const recognition = current;
      current = null;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
      }
      try {
        recognition?.abort();
      } catch {
        // Nothing to release.
      }
    },
    get done() {
      return done;
    },
  };
}
