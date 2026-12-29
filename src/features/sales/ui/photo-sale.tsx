"use client";

import { Camera, ImagePlus, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  MAX_SALE_PHOTOS,
  photoSaleDraft,
  type PhotoSaleLine,
} from "@/features/sales/domain/photo-sale";
import type { SaleDraft } from "@/features/sales/domain/sale-draft";

import { SaleForm, type SaleVariantOption } from "./sale-form";

// Four photos must fit under the 4MB upload limit together.
const ENCODE_STEPS = [
  { maxEdge: 1_600, quality: 0.8, maxBytes: 900_000 },
  { maxEdge: 1_200, quality: 0.7, maxBytes: 900_000 },
] as const;

async function shrink(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new Error("unsupported");
  for (const step of ENCODE_STEPS) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(
      1,
      step.maxEdge / Math.max(bitmap.width, bitmap.height),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", step.quality),
    );
    if (blob && blob.size <= step.maxBytes) return blob;
  }
  throw new Error("too_large");
}

interface Photo {
  id: string;
  blob: Blob;
  url: string;
}

export function PhotoSale({
  variants,
  customers,
}: {
  variants: readonly SaleVariantOption[];
  customers: readonly { id: string; name: string; balanceAgorot: number }[];
}) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    draft: SaleDraft;
    warnings: string[];
    unmatched: number;
  } | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const photosRef = useRef(photos);
  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);
  useEffect(
    () => () =>
      photosRef.current.forEach((photo) => URL.revokeObjectURL(photo.url)),
    [],
  );

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setError(null);
    const room = MAX_SALE_PHOTOS - photos.length;
    const files = Array.from(list).slice(0, Math.max(room, 0));
    if (list.length > room) {
      setError(`يمكن إضافة ${MAX_SALE_PHOTOS} صور كحد أقصى.`);
    }
    const added: Photo[] = [];
    for (const file of files) {
      try {
        const blob = await shrink(file);
        added.push({
          id: crypto.randomUUID(),
          blob,
          url: URL.createObjectURL(blob),
        });
      } catch {
        setError("تعذّر فتح إحدى الصور. جرّبي صورة أخرى.");
      }
    }
    setPhotos((current) => [...current, ...added]);
  }

  function removePhoto(id: string) {
    setPhotos((current) => {
      const photo = current.find((item) => item.id === id);
      if (photo) URL.revokeObjectURL(photo.url);
      return current.filter((item) => item.id !== id);
    });
  }

  async function analyse() {
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      photos.forEach((photo, index) =>
        body.append("photos", photo.blob, `photo-${index + 1}.jpg`),
      );
      const response = await fetch("/admin/api/sales/photo", {
        method: "POST",
        body,
      });
      const data = (await response.json().catch(() => null)) as
        | { ok: true; lines: PhotoSaleLine[]; warnings: string[] }
        | { ok: false; message: string }
        | null;
      if (!data || !data.ok) {
        setError(data?.message ?? "تعذّرت قراءة الصور. حاولي مجدداً.");
        return;
      }
      if (!data.lines.length) {
        setError(
          "لم أتعرف على أي منتج. صوّري المنتجات من قريب والاسم ظاهر، أو أدخلي البيع يدوياً.",
        );
        return;
      }
      setResult({
        draft: photoSaleDraft(data.lines, variants),
        warnings: data.warnings,
        unmatched: data.lines.filter((line) => !line.variantId).length,
      });
    } catch {
      setError("انقطع الاتصال. تأكدي من الإنترنت وحاولي مجدداً.");
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="admin-stack">
        <p className="admin-muted" aria-live="polite">
          راجعي الأصناف والكميات. لن يُخصم شيء من المخزون قبل التأكيد.
          {result.unmatched
            ? ` ${result.unmatched === 1 ? "صنف واحد" : `${result.unmatched} أصناف`} يحتاج اختيار المنتج.`
            : ""}
        </p>
        {result.warnings.length ? (
          <ul className="admin-photo-warnings">
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}
        <SaleForm
          variants={variants}
          customers={customers}
          initialDraft={result.draft}
          source="assistant"
          againHref="/admin/sales/photo"
        />
      </div>
    );
  }

  return (
    <section
      className="admin-panel admin-photo-sale"
      aria-labelledby="photo-sale-title"
    >
      <h2 id="photo-sale-title">صوّري ما اشتراه الزبون</h2>
      <p className="admin-muted">
        ضعي المنتجات بجانب بعض والأسماء ظاهرة. يمكن أكثر من صورة (حتى{" "}
        {MAX_SALE_PHOTOS}).
      </p>

      {photos.length ? (
        <ul className="admin-photo-sale-thumbs">
          {photos.map((photo, index) => (
            <li key={photo.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- local preview of an unsent photo */}
              <img src={photo.url} alt={`الصورة ${index + 1}`} />
              <button
                type="button"
                className="admin-btn admin-btn-ghost admin-btn-icon"
                aria-label={`حذف الصورة ${index + 1}`}
                disabled={busy}
                onClick={() => removePhoto(photo.id)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <input
        ref={cameraInput}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          void addFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={galleryInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          void addFiles(event.target.files);
          event.target.value = "";
        }}
      />

      <div className="admin-form-actions">
        {photos.length ? (
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            disabled={busy}
            onClick={() => void analyse()}
          >
            {busy ? (
              <>
                <LoaderCircle
                  className="admin-spin"
                  size={18}
                  aria-hidden="true"
                />
                جارٍ التعرف على المنتجات…
              </>
            ) : (
              "تعرّف على المنتجات"
            )}
          </button>
        ) : null}
        {photos.length < MAX_SALE_PHOTOS ? (
          <button
            type="button"
            className={`admin-btn ${photos.length ? "admin-btn-secondary" : "admin-btn-primary"}`}
            disabled={busy}
            onClick={() => cameraInput.current?.click()}
          >
            <Camera size={18} aria-hidden="true" />
            {photos.length ? "صورة أخرى" : "التقاط صورة"}
          </button>
        ) : null}
        {photos.length < MAX_SALE_PHOTOS ? (
          <button
            type="button"
            className="admin-btn admin-btn-ghost"
            disabled={busy}
            onClick={() => galleryInput.current?.click()}
          >
            <ImagePlus size={18} aria-hidden="true" />
            من المعرض
          </button>
        ) : null}
      </div>

      {error ? (
        <p className="admin-form-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
