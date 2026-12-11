"use client";

import { Share2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useI18n } from "@/i18n/i18n-provider";
import { Sheet } from "@/shared/ui/sheet";

type Props = {
  name: string;
  detail: string;
  /** The detail line on the story image; defaults to detail. */
  storyDetail?: string;
  price: string;
  photo?: string;
  variantId: string | null;
  unitId: string | null;
};

type Story = { file: File; preview: string; canShare: boolean };

export function ProductShare({
  name,
  detail,
  storyDetail = detail,
  price,
  photo,
  variantId,
  unitId,
}: Props) {
  const { m, locale } = useI18n();
  const t = m.catalog.share;
  const [url, setUrl] = useState("");
  const [notice, setNotice] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [story, setStory] = useState<Story | null>(null);
  const request = useRef(0);
  const link = useRef<HTMLInputElement>(null);
  const previewUrl = useRef<string | null>(null);

  useEffect(
    () => () => {
      request.current++;
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [],
  );

  function open() {
    const target = new URL(window.location.pathname, window.location.origin);
    if (variantId) target.searchParams.set("variant", variantId);
    if (unitId) target.searchParams.set("unit", unitId);
    setNotice("");
    setUrl(target.href);
  }

  function close() {
    request.current++;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setUrl("");
    setPreparing(false);
    setStory(null);
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setNotice(t.copied);
    } catch {
      link.current?.focus();
      link.current?.select();
      setNotice(t.copyManual);
    }
  }

  async function shareLink() {
    setNotice("");
    try {
      if (!navigator.share) {
        await copyLink();
        return;
      }
      await navigator.share({
        title: name,
        text: [name, detail, price, url].filter(Boolean).join("\n"),
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        await copyLink();
      }
    }
  }

  async function prepareStory() {
    const id = ++request.current;
    setNotice("");
    setPreparing(true);
    try {
      const { createProductStory } = await import("./product-story-image");
      const blob = await createProductStory({
        name,
        detail: storyDetail,
        price,
        photo,
        direction: locale === "ar" ? "rtl" : "ltr",
        domain: new URL(url).hostname.replace(/^www\./, ""),
      });
      if (id !== request.current) return;
      const file = new File([blob], "maytha-story.png", { type: "image/png" });
      const preview = URL.createObjectURL(file);
      previewUrl.current = preview;
      setStory({
        file,
        preview,
        canShare: Boolean(navigator.canShare?.({ files: [file] })),
      });
    } catch {
      if (id === request.current) setNotice(t.imageError);
    } finally {
      if (id === request.current) setPreparing(false);
    }
  }

  async function shareStory(file: File) {
    setNotice("");
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        setNotice(t.shareError);
    }
  }

  return (
    <>
      <button type="button" className="product-share-trigger" onClick={open}>
        <Share2 size={18} aria-hidden="true" />
        {t.title}
      </button>
      <Sheet open={Boolean(url)} onClose={close} title={t.title} centered>
        <div className="product-share-panel">
          <div className="product-share-actions">
            <button type="button" onClick={shareLink}>
              {t.send}
            </button>
            {story ? (
              <>
                {story.canShare ? (
                  <button type="button" onClick={() => shareStory(story.file)}>
                    {t.sendImage}
                  </button>
                ) : null}
                <a href={story.preview} download={story.file.name}>
                  {t.saveImage}
                </a>
              </>
            ) : (
              <button type="button" disabled={preparing} onClick={prepareStory}>
                {preparing ? t.preparing : t.story}
              </button>
            )}
          </div>
          {story ? (
            <>
              {/* The source is a local blob generated in this dialog. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={story.preview}
                alt={t.preview}
                width={1080}
                height={1920}
              />
              <p>{t.instructions}</p>
            </>
          ) : null}
          <div className="product-share-link">
            <input
              ref={link}
              value={url}
              readOnly
              dir="ltr"
              aria-label={t.link}
            />
            <button type="button" onClick={copyLink}>
              {t.copy}
            </button>
          </div>
          {notice ? <p role="status">{notice}</p> : null}
        </div>
      </Sheet>
    </>
  );
}
