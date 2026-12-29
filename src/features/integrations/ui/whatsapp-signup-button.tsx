"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

interface FacebookSdk {
  init(options: {
    appId: string;
    autoLogAppEvents: boolean;
    xfbml: boolean;
    version: string;
  }): void;
  login(
    callback: (response: { authResponse?: { code?: string } | null }) => void,
    options: Record<string, unknown>,
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_URL = "https://connect.facebook.net/en_US/sdk.js";

function loadSdk(appId: string, version: string): Promise<FacebookSdk> {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onerror = () => reject(new Error("sdk"));
    document.body.appendChild(script);
  });
}

/**
 * Meta Embedded Signup: the owner signs in on Facebook's own window, picks or creates the
 * WhatsApp Business account and number, and we receive only a one-time code plus the ids.
 */
export function WhatsAppSignupButton({
  appId,
  configId,
  graphVersion,
  coexistence,
}: {
  appId: string;
  configId: string;
  graphVersion: string;
  coexistence: boolean;
}) {
  const [state, setState] = useState<"idle" | "working" | "done" | "error">(
    "idle",
  );
  const [message, setMessage] = useState("");
  const router = useRouter();
  const session = useRef<{ wabaId?: string; phoneNumberId?: string }>({});

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      let origin: URL;
      try {
        origin = new URL(event.origin);
      } catch {
        return;
      }
      if (
        origin.hostname !== "facebook.com" &&
        !origin.hostname.endsWith(".facebook.com")
      )
        return;
      try {
        const data =
          typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (String(data.event).startsWith("FINISH")) {
          session.current = {
            wabaId: data.data?.waba_id,
            phoneNumberId: data.data?.phone_number_id,
          };
        } else if (data.event === "CANCEL") {
          setState("idle");
        }
      } catch {
        // Other messages from Facebook's window are not ours.
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  async function start() {
    setState("working");
    setMessage("");
    let sdk: FacebookSdk;
    try {
      sdk = await loadSdk(appId, graphVersion);
    } catch {
      setState("error");
      setMessage(
        "ما قدرنا نفتح نافذة فيسبوك. تأكدي من الإنترنت وجرّبي مرة ثانية.",
      );
      return;
    }
    sdk.login(
      (response) => {
        const code = response.authResponse?.code;
        if (!code) {
          setState("idle");
          return;
        }
        // The ids arrive by postMessage just before or after the login callback.
        const finish = async (attempt = 0) => {
          const { wabaId, phoneNumberId } = session.current;
          if ((!wabaId || !phoneNumberId) && attempt < 10) {
            setTimeout(() => void finish(attempt + 1), 300);
            return;
          }
          const result = await fetch(
            "/admin/api/integrations/whatsapp/connect",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ code, wabaId, phoneNumberId }),
            },
          )
            .then((res) => res.json() as Promise<{ ok: boolean }>)
            .catch(() => ({ ok: false }));
          if (result.ok) {
            setState("done");
            router.push("/admin/integrations?result=connected");
            router.refresh();
          } else {
            setState("error");
            setMessage(
              "ما زبط الربط. جرّبي مرة ثانية، وإذا تكرر راجعي خطوات الإعداد.",
            );
          }
        };
        void finish();
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: {
          setup: {},
          featureType: coexistence ? "whatsapp_business_app_onboarding" : "",
          sessionInfoVersion: "3",
        },
      },
    );
  }

  return (
    <>
      <button
        type="button"
        className="admin-btn admin-btn-primary"
        onClick={() => void start()}
        disabled={state === "working" || state === "done"}
      >
        {state === "working" ? "جاري الربط…" : "اربط"}
      </button>
      {message ? (
        <p className="admin-media-message" data-tone="error" role="alert">
          {message}
        </p>
      ) : null}
    </>
  );
}
