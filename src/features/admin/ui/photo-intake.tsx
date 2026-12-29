"use client";

import Image from "next/image";
import Link from "next/link";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ImagePlus,
  LoaderCircle,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { CategoryOptions } from "@/features/admin/ui/admin-categories";
import { StickyAction } from "@/features/admin/ui/kit";
import type { IntakeItemView } from "@/features/admin/product-intake/server/intake-service";
import {
  isolationIssueLabels,
  type IsolationIssue,
} from "@/features/admin/product-intake/domain/isolation";
import {
  exclusionLabels,
  marketScopeLabels,
} from "@/features/admin/product-intake/domain/market";
import {
  profitPerUnit,
  suggestSellPrice,
} from "@/features/admin/product-intake/domain/pricing";
import {
  formatAgorotAsIlsInput,
  parseIlsToAgorot,
} from "@/shared/lib/parse-ils";

type Batch = { id: string; status: string; items: IntakeItemView[] };
type Pending = { key: string; file: File; url: string; group: number };
type Draft = {
  nameAr: string;
  nameEn: string;
  brand: string;
  size: string;
  color: string;
  scent: string;
  categoryId: string;
  description: string;
  barcode: string;
  packCount: string;
  costIls: string;
  sellPriceIls: string;
  stockQuantity: string;
  duplicatesAcknowledged: boolean;
};

const API = "/admin/api/product-intake";
const MAX_PHOTOS = 4;

function ils(agorot: number | null | undefined) {
  return agorot === null || agorot === undefined
    ? "—"
    : `${formatAgorotAsIlsInput(agorot)} ₪`;
}

function draftOf(item: IntakeItemView): Draft {
  const values = item.values;
  return {
    nameAr: values.nameAr ?? "",
    nameEn: values.nameEn ?? "",
    brand: values.brand ?? "",
    size: values.size ?? "",
    color: values.color ?? "",
    scent: values.scent ?? "",
    categoryId: values.categoryId ?? "",
    description: values.description ?? "",
    barcode: values.barcode ?? "",
    packCount: values.packCount ?? "",
    costIls: item.costAgorot ? formatAgorotAsIlsInput(item.costAgorot) : "",
    sellPriceIls: item.sellPriceAgorot
      ? formatAgorotAsIlsInput(item.sellPriceAgorot)
      : "",
    stockQuantity:
      item.stockQuantity === null ? "" : String(item.stockQuantity),
    duplicatesAcknowledged: Boolean(values.duplicatesAcknowledged),
  };
}

function payloadOf(draft: Draft) {
  return {
    values: {
      nameAr: draft.nameAr,
      nameEn: draft.nameEn,
      brand: draft.brand,
      size: draft.size,
      color: draft.color,
      scent: draft.scent,
      categoryId: draft.categoryId,
      description: draft.description,
      barcode: draft.barcode.replace(/\D/g, ""),
      packCount: draft.packCount.replace(/\D/g, ""),
      duplicatesAcknowledged: draft.duplicatesAcknowledged,
    },
    costIls: draft.costIls,
    sellPriceIls: draft.sellPriceIls,
    stockQuantity: draft.stockQuantity.trim(),
  };
}

/** What the photo reading proposed, one tap away once the owner has changed the field. */
function SuggestionChoice({
  suggested,
  current,
  onPick,
}: {
  suggested: string | undefined;
  current: string;
  onPick: (value: string) => void;
}) {
  if (!suggested || suggested.trim() === current.trim()) return null;
  return (
    <button
      type="button"
      className="pi-suggestion"
      onClick={() => onPick(suggested)}
    >
      من الصورة: {suggested}
    </button>
  );
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, init);
  const payload = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    message?: string;
  } & T;
  if (!response.ok || !payload.ok)
    throw new Error(payload.message ?? "حدث خطأ. حاول مرة أخرى.");
  return payload;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Large phone photos are scaled down on the device so a batch uploads quickly on mobile data. */
async function shrink(file: File): Promise<Blob> {
  if (file.size <= 3_000_000 || typeof createImageBitmap !== "function")
    return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2_000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas
      .getContext("2d")
      ?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.88),
    );
    return blob ?? file;
  } catch {
    return file;
  }
}

export function PhotoIntake() {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<Pending[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [step, setStep] = useState<"edit" | "review">("edit");

  useEffect(() => {
    call<{ batch: Batch | null }>("/batches")
      .then((payload) => setBatch(payload.batch))
      .catch((error: Error) => setMessage(error.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(
    () => () => pending.forEach((photo) => URL.revokeObjectURL(photo.url)),
    // Only on unmount; removed photos are revoked where they are removed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  function addFiles(list: FileList | null) {
    if (!list?.length) return;
    // Copy now: the input is cleared right after, which empties the live FileList before React
    // runs the updater (production builds run it later than development does).
    const files = [...list];
    setPending((current) => {
      let group = current.reduce((top, photo) => Math.max(top, photo.group), 0);
      return [
        ...current,
        ...files.map((file) => ({
          key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`,
          file,
          url: URL.createObjectURL(file),
          group: ++group,
        })),
      ];
    });
  }

  const groups = [...new Set(pending.map((photo) => photo.group))].map(
    (group) => pending.filter((photo) => photo.group === group),
  );

  function joinSelected() {
    const chosen = pending.filter((photo) => selected.has(photo.key));
    if (chosen.length < 2) {
      setMessage("حدّد صورتين أو أكثر لنفس المنتج.");
      return;
    }
    if (chosen.length > MAX_PHOTOS) {
      setMessage("أربع صور كحد أقصى للمنتج الواحد.");
      return;
    }
    const target = Math.min(...chosen.map((photo) => photo.group));
    setPending((current) =>
      current.map((photo) =>
        selected.has(photo.key) ? { ...photo, group: target } : photo,
      ),
    );
    setSelected(new Set());
    setMessage(null);
  }

  function splitAll() {
    setPending((current) =>
      current.map((photo, index) => ({ ...photo, group: index + 1 })),
    );
    setSelected(new Set());
  }

  function removePhoto(key: string) {
    setPending((current) => {
      const photo = current.find((item) => item.key === key);
      if (photo) URL.revokeObjectURL(photo.url);
      return current.filter((item) => item.key !== key);
    });
  }

  async function analyse() {
    if (!groups.length) return;
    setBusy(true);
    setMessage(null);
    setProgress([]);
    let current = batch;
    try {
      if (!current || current.status !== "open")
        current = (await call<{ batch: Batch }>("/batches", { method: "POST" }))
          .batch;
      setBatch(current);
    } catch (error) {
      setMessage((error as Error).message);
      setBusy(false);
      return;
    }
    const done: string[] = [];
    // One product at a time: each is saved on the server as soon as it is read.
    for (const [index, group] of groups.entries()) {
      const label = `منتج ${index + 1}`;
      setProgress((lines) => [...lines, `${label}: جارٍ التنظيف والقراءة…`]);
      try {
        const body = new FormData();
        for (const photo of group)
          body.append("photo", await shrink(photo.file), photo.file.name);
        const { item } = await call<{ item: IntakeItemView }>(
          `/batches/${current!.id}/items`,
          { method: "POST", body },
        );
        setBatch((value) =>
          value ? { ...value, items: [...value.items, item] } : value,
        );
        done.push(...group.map((photo) => photo.key));
        setProgress((lines) => [
          ...lines.slice(0, -1),
          `${label}: ${item.status === "failed" ? "تعذّر" : "جاهز للمراجعة"}`,
        ]);
      } catch (error) {
        setProgress((lines) => [
          ...lines.slice(0, -1),
          `${label}: ${(error as Error).message}`,
        ]);
      }
    }
    setPending((list) => {
      for (const photo of list)
        if (done.includes(photo.key)) URL.revokeObjectURL(photo.url);
      return list.filter((photo) => !done.includes(photo.key));
    });
    setBusy(false);
  }

  function replaceItem(item: IntakeItemView) {
    setBatch((value) =>
      value
        ? {
            ...value,
            items: value.items.map((entry) =>
              entry.id === item.id ? item : entry,
            ),
          }
        : value,
    );
  }

  if (loading)
    return (
      <p className="sp-muted" role="status">
        <LoaderCircle className="admin-spin" size={18} aria-hidden="true" />{" "}
        جارٍ التحميل…
      </p>
    );

  const items = batch?.items ?? [];

  if (step === "review" && batch)
    return (
      <BatchReview
        batch={batch}
        onBack={() => setStep("edit")}
        onPublished={(next) => setBatch(next)}
      />
    );

  return (
    <div className="pi-page">
      <section className="sp-card" aria-labelledby="pi-capture">
        <h2 className="sp-card-title" id="pi-capture">
          <Camera size={20} aria-hidden="true" />
          ١. صوّر المنتجات
        </h2>
        <p className="sp-muted">
          صوّر كل منتج على حدة، أو ارفع عدة صور. صور المنتج الواحد (الأمام
          والخلف) اجمعها في منتج واحد.
        </p>
        <input
          ref={cameraRef}
          className="sr-only"
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          aria-label="التقاط صور المنتجات بالكاميرا"
          data-testid="pi-camera"
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />
        <input
          ref={galleryRef}
          className="sr-only"
          type="file"
          accept="image/*"
          multiple
          aria-label="رفع صور المنتجات"
          data-testid="pi-upload"
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />
        <div className="pi-actions">
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            onClick={() => cameraRef.current?.click()}
          >
            <Camera size={20} aria-hidden="true" />
            التقاط بالكاميرا
          </button>
          <button
            type="button"
            className="admin-btn admin-btn-secondary"
            onClick={() => galleryRef.current?.click()}
          >
            <ImagePlus size={20} aria-hidden="true" />
            رفع صور
          </button>
        </div>

        {groups.length ? (
          <>
            <ol className="pi-groups" aria-label="المنتجات قبل التحليل">
              {groups.map((group, index) => (
                <li className="pi-group" key={group[0]!.key}>
                  <strong>منتج {index + 1}</strong>
                  <div className="pi-thumbs">
                    {group.map((photo) => (
                      <div
                        className="pi-thumb"
                        key={photo.key}
                        data-selected={selected.has(photo.key)}
                      >
                        <div className="pi-thumb-frame">
                          <Image
                            src={photo.url}
                            alt={`صورة من ${photo.file.name}`}
                            fill
                            unoptimized
                            sizes="96px"
                          />
                        </div>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.has(photo.key)}
                            onChange={(event) =>
                              setSelected((current) => {
                                const next = new Set(current);
                                if (event.target.checked) next.add(photo.key);
                                else next.delete(photo.key);
                                return next;
                              })
                            }
                          />
                          تحديد
                        </label>
                        <button
                          type="button"
                          className="admin-btn admin-btn-secondary"
                          onClick={() => removePhoto(photo.key)}
                          aria-label={`حذف الصورة ${photo.file.name}`}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ol>
            <div className="pi-actions">
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={joinSelected}
                disabled={busy}
              >
                اجمع المحدد في منتج واحد
              </button>
              <button
                type="button"
                className="admin-btn admin-btn-secondary"
                onClick={splitAll}
                disabled={busy}
              >
                افصل كل صورة كمنتج
              </button>
              <button
                type="button"
                className="admin-btn admin-btn-primary"
                onClick={analyse}
                disabled={busy}
              >
                {busy ? (
                  <LoaderCircle
                    className="admin-spin"
                    size={20}
                    aria-hidden="true"
                  />
                ) : null}
                {busy ? "جارٍ التحليل…" : `حلّل ${groups.length} منتج`}
              </button>
            </div>
          </>
        ) : null}
        {progress.length ? (
          <ul className="pi-progress" aria-live="polite">
            {progress.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        ) : null}
        {message ? (
          <p className="sp-note" data-tone="error" role="alert">
            {message}
          </p>
        ) : null}
      </section>

      {items.map((item, index) => (
        <ItemEditor
          key={item.id}
          item={item}
          number={index + 1}
          onChange={replaceItem}
          onRemoved={() =>
            setBatch((value) =>
              value
                ? {
                    ...value,
                    items: value.items.filter((entry) => entry.id !== item.id),
                  }
                : value,
            )
          }
        />
      ))}

      {items.length ? (
        <StickyAction>
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            onClick={() => setStep("review")}
          >
            مراجعة الدفعة والنشر
          </button>
        </StickyAction>
      ) : null}
    </div>
  );
}

function ItemEditor({
  item,
  number,
  onChange,
  onRemoved,
}: {
  item: IntakeItemView;
  number: number;
  onChange: (item: IntakeItemView) => void;
  onRemoved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(item));
  const [dirty, setDirty] = useState(false);
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  }, [draft]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: string; text: string } | null>(
    null,
  );
  const published = item.status === "published";
  const headingId = `pi-item-${item.id}`;

  function set<K extends keyof Draft>(name: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [name]: value }));
    setDirty(true);
  }

  async function run(
    label: string,
    action: () => Promise<IntakeItemView | void>,
  ) {
    setBusy(label);
    setMessage(null);
    try {
      const next = await action();
      if (next) {
        onChange(next);
        setDraft(draftOf(next));
        setDirty(false);
      }
      return true;
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message });
      return false;
    } finally {
      setBusy(null);
    }
  }

  const save = (extra: Record<string, unknown> = {}) =>
    run("save", async () => {
      const { item: next } = await call<{ item: IntakeItemView }>(
        `/items/${item.id}`,
        jsonInit("PATCH", { ...payloadOf(draft), ...extra }),
      );
      setMessage({ tone: "ok", text: "حُفظت المسودة." });
      return next;
    });

  /** Typing is kept: leaving a field saves the draft quietly, so nothing is lost before review. */
  async function autosave() {
    if (!dirty || busy || published) return;
    const sent = draft;
    try {
      const { item: next } = await call<{ item: IntakeItemView }>(
        `/items/${item.id}`,
        jsonInit("PATCH", payloadOf(sent)),
      );
      onChange(next);
      // Only when nothing was typed meanwhile; otherwise the newer typing wins.
      if (latest.current === sent) {
        setDraft(draftOf(next));
        setDirty(false);
      }
    } catch {
      // The explicit save button reports the problem; a quiet save stays quiet.
    }
  }

  const review = (name: keyof IntakeItemView["suggestions"]) =>
    Boolean(item.suggestions[name]?.needsReview);
  const costAgorot = parseIlsToAgorot(draft.costIls.trim());
  const sellAgorot = parseIlsToAgorot(draft.sellPriceIls.trim());
  const profit = profitPerUnit(sellAgorot, costAgorot);
  const market = item.market;
  // Worked out again from the cost typed now, so a cost entered after the search still counts.
  const suggestion = market
    ? suggestSellPrice({ market: market.summary, costAgorot })
    : null;

  return (
    <section
      className="sp-card"
      aria-labelledby={headingId}
      data-testid="pi-item"
    >
      <h2 className="sp-card-title" id={headingId}>
        منتج {number}
        {published ? (
          <span className="pi-badge" data-tone="ok">
            <CheckCircle2 size={14} aria-hidden="true" /> منشور
          </span>
        ) : null}
      </h2>
      {item.error ? (
        <p className="sp-note" data-tone="warning">
          {item.error}
        </p>
      ) : null}

      {item.photos.map((photo, index) => (
        <fieldset
          key={photo.originalSrc}
          className="pi-group"
          disabled={published}
        >
          <legend>الصورة {index + 1}: اختر ما يظهر في المتجر</legend>
          <div className="pi-compare">
            <label className="pi-choice">
              <div className="pi-choice-frame">
                <Image
                  src={photo.originalSrc}
                  alt="الصورة الأصلية"
                  fill
                  unoptimized
                  sizes="50vw"
                />
              </div>
              <span>
                <input
                  type="radio"
                  name={`use-${item.id}-${index}`}
                  checked={photo.use === "original"}
                  onChange={() =>
                    save({
                      photoUse: item.photos.map((entry, position) =>
                        position === index ? "original" : entry.use,
                      ),
                    })
                  }
                />
                الأصلية
              </span>
            </label>
            <label className="pi-choice">
              <div className="pi-choice-frame">
                {photo.processedSrc ? (
                  <Image
                    src={photo.processedSrc}
                    alt="الصورة بعد إزالة الخلفية"
                    fill
                    unoptimized
                    sizes="50vw"
                  />
                ) : null}
              </div>
              <span>
                <input
                  type="radio"
                  name={`use-${item.id}-${index}`}
                  checked={photo.use === "processed"}
                  disabled={!photo.processedSrc}
                  onChange={() =>
                    save({
                      photoUse: item.photos.map((entry, position) =>
                        position === index ? "processed" : entry.use,
                      ),
                    })
                  }
                />
                بخلفية بيضاء
              </span>
            </label>
          </div>
          {photo.processingError ? (
            <p className="sp-note" data-tone="warning">
              {photo.processingError}
            </p>
          ) : null}
          {photo.quality?.weak ? (
            <p className="sp-note" data-tone="warning" data-testid="pi-weak">
              <AlertTriangle size={16} aria-hidden="true" /> فصل المنتج ضعف:{" "}
              {photo.quality.issues
                .map((issue) => isolationIssueLabels[issue as IsolationIssue])
                .join("، ")}
              . اختر الأصلية أو أعد المحاولة.
            </p>
          ) : null}
          {!published && (photo.quality?.weak || !photo.processedSrc) ? (
            <button
              type="button"
              className="admin-btn admin-btn-secondary"
              disabled={Boolean(busy)}
              onClick={() =>
                run(
                  "retry",
                  async () =>
                    (
                      await call<{ item: IntakeItemView }>(
                        `/items/${item.id}/retry-photo`,
                        jsonInit("POST", { index }),
                      )
                    ).item,
                )
              }
            >
              <RefreshCw size={18} aria-hidden="true" />
              {busy === "retry"
                ? "جارٍ إعادة المحاولة…"
                : "إعادة المحاولة من وسط الصورة"}
            </button>
          ) : null}
        </fieldset>
      ))}

      <fieldset className="pi-fields" disabled={published} onBlur={autosave}>
        <legend className="sr-only">بيانات المنتج</legend>
        {(
          [
            ["nameAr", "اسم المنتج", "pi-wide"],
            ["nameEn", "الاسم بالإنجليزية (كما على العبوة)", "pi-wide"],
            ["brand", "العلامة التجارية", ""],
            ["size", "الحجم (مثل 1 لتر)", ""],
            ["color", "اللون", ""],
            ["scent", "النوع أو الرائحة", ""],
            ["packCount", "عدد القطع في العبوة", ""],
            ["barcode", "الباركود", ""],
          ] as const
        ).map(([name, label, wide]) => (
          <label
            key={name}
            className={`pi-field ${wide}`}
            data-review={review(name)}
          >
            <span>
              {label}
              {review(name) ? <span className="pi-badge">راجع</span> : null}
            </span>
            <input
              value={draft[name]}
              dir={
                name === "barcode" || name === "packCount" || name === "nameEn"
                  ? "ltr"
                  : undefined
              }
              inputMode={
                name === "barcode" || name === "packCount"
                  ? "numeric"
                  : undefined
              }
              onChange={(event) => set(name, event.target.value)}
            />
            <SuggestionChoice
              suggested={item.suggestions[name]?.value}
              current={draft[name]}
              onPick={(value) => set(name, value)}
            />
          </label>
        ))}
        <label className="pi-field" data-review={review("categoryId")}>
          <span>
            القسم
            {review("categoryId") ? (
              <span className="pi-badge">راجع</span>
            ) : null}
          </span>
          <select
            value={draft.categoryId}
            onChange={(event) => set("categoryId", event.target.value)}
          >
            <option value="">اختر القسم</option>
            <CategoryOptions />
          </select>
        </label>
        <label className="pi-field pi-wide" data-review={review("description")}>
          <span>
            وصف قصير
            {review("description") ? (
              <span className="pi-badge">راجع</span>
            ) : null}
          </span>
          <textarea
            rows={2}
            value={draft.description}
            onChange={(event) => set("description", event.target.value)}
          />
        </label>
      </fieldset>

      {item.duplicates.length ? (
        <div
          className="sp-note"
          data-tone="warning"
          data-testid="pi-duplicates"
        >
          <strong>قد يكون هذا المنتج موجوداً:</strong>
          <ul>
            {item.duplicates.map((match) => (
              <li key={match.domainId}>
                <Link
                  href={`/admin/products/${match.domainId}`}
                  prefetch={false}
                >
                  {match.nameAr}
                </Link>{" "}
                (
                {match.reason === "barcode"
                  ? "نفس الباركود"
                  : "نفس الاسم والحجم"}
                {match.archived ? "، مؤرشف" : ""})
              </li>
            ))}
          </ul>
          <label className="pi-confirm">
            <input
              type="checkbox"
              checked={draft.duplicatesAcknowledged}
              disabled={published}
              onChange={(event) =>
                set("duplicatesAcknowledged", event.target.checked)
              }
            />
            راجعتُها، وهذا منتج جديد
          </label>
        </div>
      ) : null}

      <div className="pi-group" aria-labelledby={`${headingId}-market`}>
        <strong id={`${headingId}-market`}>سعر السوق</strong>
        {market ? (
          <MarketPanel market={market} />
        ) : (
          <p className="sp-muted">
            نبحث في الإنترنت عن سعر المنتج نفسه في متاجر جنين والضفة، ثم باقي
            فلسطين.
          </p>
        )}
        {!published ? (
          <button
            type="button"
            className="admin-btn admin-btn-secondary"
            disabled={Boolean(busy)}
            onClick={async () => {
              if (dirty && !(await save())) return;
              await run(
                "market",
                async () =>
                  (
                    await call<{ item: IntakeItemView }>(
                      `/items/${item.id}/market`,
                      { method: "POST" },
                    )
                  ).item,
              );
            }}
          >
            <Search size={18} aria-hidden="true" />
            {busy === "market"
              ? "جارٍ البحث…"
              : market
                ? "ابحث مرة أخرى"
                : "ابحث عن سعر السوق"}
          </button>
        ) : null}
      </div>

      <fieldset className="pi-fields" disabled={published} onBlur={autosave}>
        <legend className="sr-only">التكلفة والسعر والكمية</legend>
        <label className="pi-field">
          <span>تكلفة القطعة (₪)</span>
          <input
            inputMode="decimal"
            dir="ltr"
            value={draft.costIls}
            onChange={(event) => set("costIls", event.target.value)}
          />
        </label>
        <label className="pi-field">
          <span>سعر البيع (₪)</span>
          <input
            inputMode="decimal"
            dir="ltr"
            value={draft.sellPriceIls}
            onChange={(event) => set("sellPriceIls", event.target.value)}
          />
        </label>
        <label className="pi-field">
          <span>الكمية في المخزون (قطع)</span>
          <input
            inputMode="numeric"
            dir="ltr"
            value={draft.stockQuantity}
            onChange={(event) => set("stockQuantity", event.target.value)}
          />
          <small className="sp-muted">
            اكتبها بنفسك؛ لا تُقدَّر من الصورة.
          </small>
        </label>
        <p className="pi-field" aria-live="polite">
          <span>الربح المتوقع للقطعة</span>
          <span data-testid="pi-profit">
            {profit === null ? "—" : ils(profit)}
          </span>
        </p>
        {suggestion?.suggestedAgorot ? (
          <div className="pi-wide pi-suggested" data-testid="pi-suggested">
            <p>
              <strong>
                السعر المقترح: {ils(suggestion.suggestedAgorot)}
              </strong>{" "}
              <span className="sp-muted">(تقدير)</span>
            </p>
            <p className="sp-muted">
              {suggestion.basis === "market"
                ? "قريب من وسط الأسعار التي وجدناها. القرار لك."
                : suggestion.basis === "market_below_cost"
                  ? "السوق أرخص من تكلفتك، فاقترحنا هامشاً بسيطاً فوق التكلفة."
                  : "لم نجد أسعاراً كافية، فحسبناه من تكلفتك بهامش 25٪."}
            </p>
            <button
              type="button"
              className="admin-btn admin-btn-secondary"
              onClick={() =>
                set(
                  "sellPriceIls",
                  formatAgorotAsIlsInput(suggestion.suggestedAgorot!),
                )
              }
            >
              استخدم المقترح
            </button>
          </div>
        ) : null}
      </fieldset>

      {message ? (
        <p
          className="sp-note"
          data-tone={message.tone}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.text}
        </p>
      ) : null}
      {!published ? (
        <div className="pi-actions">
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            disabled={Boolean(busy)}
            onClick={() => save()}
          >
            {busy === "save" ? "جارٍ الحفظ…" : "حفظ كمسودة"}
          </button>
          <button
            type="button"
            className="admin-btn admin-btn-secondary"
            disabled={Boolean(busy)}
            onClick={() =>
              run("remove", async () => {
                await call(`/items/${item.id}`, { method: "DELETE" });
                onRemoved();
              })
            }
          >
            <Trash2 size={18} aria-hidden="true" />
            حذف من الدفعة
          </button>
        </div>
      ) : null}
    </section>
  );
}

function MarketPanel({
  market,
}: {
  market: NonNullable<IntakeItemView["market"]>;
}) {
  const comparable = market.observations.filter((item) => item.comparable);
  const excluded = market.observations.filter((item) => !item.comparable);
  return (
    <div className="pi-fields" data-testid="pi-market">
      <p className="pi-wide sp-muted">
        بحثنا {market.query.kind === "barcode" ? "بالباركود" : "بالاسم والحجم"}{" "}
        «{market.query.query}» في:{" "}
        {market.scopesSearched
          .map((scope) => marketScopeLabels[scope])
          .join("، ") || "لم يُبحث (البيانات قليلة)"}
        . تاريخ الفحص {market.checkedOn}.
      </p>
      {market.summary.sufficient ? (
        <p className="pi-range pi-wide">
          <span>أقل سعر: {ils(market.summary.minAgorot)}</span>
          <span>الوسط: {ils(market.summary.medianAgorot)}</span>
          <span>أعلى سعر: {ils(market.summary.maxAgorot)}</span>
        </p>
      ) : (
        <p className="sp-note pi-wide" data-tone="warning" role="status">
          أسعار السوق غير كافية:{" "}
          {comparable.length
            ? "وجدنا سعراً واحداً مطابقاً فقط، وهذا لا يكفي للمقارنة."
            : "لم نجد سعراً منشوراً لهذا المنتج بنفس الحجم. حدّد السعر بنفسك."}
        </p>
      )}
      <p className="pi-wide sp-muted">
        أسعار من صفحات على الإنترنت، للاسترشاد فقط. افتح الرابط للتأكد.
      </p>
      {comparable.length ? (
        <ul className="pi-evidence pi-wide" aria-label="أسعار مطابقة">
          {comparable.map((entry) => (
            <li key={entry.url}>
              <strong>
                {entry.storeName || "متجر"}: {ils(entry.priceAgorot)}
                {entry.isOffer ? (
                  <span className="pi-badge">عرض مؤقت</span>
                ) : null}
              </strong>
              <small>
                الحجم {entry.sizeText || "—"} · {entry.packCount} قطعة ·{" "}
                {marketScopeLabels[entry.scope]} · فُحص {entry.checkedOn}
                {entry.deliveryFeeAgorot !== null
                  ? ` · توصيل منفصل ${ils(entry.deliveryFeeAgorot)}`
                  : ""}
              </small>
              <a
                href={entry.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                dir="ltr"
              >
                {entry.url}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {excluded.length ? (
        <details className="pi-wide">
          <summary>أسعار مستبعدة من المقارنة ({excluded.length})</summary>
          <ul className="pi-evidence">
            {excluded.map((entry, index) => (
              <li key={`${entry.url}-${index}`}>
                <span>
                  {entry.storeName || "متجر"}: {ils(entry.priceAgorot)} —{" "}
                  {entry.exclusionReason
                    ? exclusionLabels[entry.exclusionReason]
                    : ""}
                </span>
                <a
                  href={entry.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  dir="ltr"
                >
                  {entry.url}
                </a>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function BatchReview({
  batch,
  onBack,
  onPublished,
}: {
  batch: Batch;
  onBack: () => void;
  onPublished: (batch: Batch) => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState<{ tone: string; text: string } | null>(
    null,
  );
  const waiting = batch.items.filter(
    (item) => item.status === "ready" || item.status === "processing",
  );

  async function publish() {
    setBusy(true);
    setMessage(null);
    try {
      const payload = await call<{
        results: Array<{
          itemId: string;
          outcome: { ok: boolean; problems?: string[] };
        }>;
        batch: Batch;
      }>(`/batches/${batch.id}/publish`, jsonInit("POST", { confirm: true }));
      onPublished(payload.batch);
      const failed = payload.results.filter((result) => !result.outcome.ok);
      setProblems(
        Object.fromEntries(
          failed.map((result) => [
            result.itemId,
            result.outcome.problems ?? [],
          ]),
        ),
      );
      const published = payload.results.length - failed.length;
      setMessage(
        failed.length
          ? {
              tone: "warning",
              text: `نُشر ${published} منتج. ${failed.length} يحتاج تعديلاً، والباقي محفوظ كمسودة.`,
            }
          : {
              tone: "ok",
              text: `نُشرت المنتجات (${published}). تظهر الآن في المتجر.`,
            },
      );
      setConfirmed(false);
    } catch (error) {
      setMessage({ tone: "error", text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pi-page">
      <section className="sp-card" aria-labelledby="pi-review">
        <h2 className="sp-card-title" id="pi-review">
          مراجعة الدفعة
        </h2>
        <ul className="pi-review-list">
          {batch.items.map((item, index) => {
            const photo = item.photos[0];
            const src =
              photo && photo.use === "processed" && photo.processedSrc
                ? photo.processedSrc
                : photo?.originalSrc;
            return (
              <li
                className="pi-review-row"
                key={item.id}
                data-testid="pi-review-row"
              >
                <div className="pi-thumb-frame">
                  {src ? (
                    <Image src={src} alt="" fill unoptimized sizes="64px" />
                  ) : null}
                </div>
                <div>
                  <p>
                    <strong>{item.values.nameAr || `منتج ${index + 1}`}</strong>
                    {item.status === "published" ? (
                      <span className="pi-badge" data-tone="ok">
                        منشور
                      </span>
                    ) : item.status === "failed" ? (
                      <span className="pi-badge">تعذّر</span>
                    ) : (
                      <span className="pi-badge" data-tone="info">
                        مسودة
                      </span>
                    )}
                  </p>
                  <p className="sp-muted">
                    {[item.values.brand, item.values.size]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <p>
                    السعر {ils(item.sellPriceAgorot)} · الكمية{" "}
                    {item.stockQuantity ?? "—"} · الربح للقطعة{" "}
                    {ils(profitPerUnit(item.sellPriceAgorot, item.costAgorot))}
                  </p>
                  {problems[item.id]?.length ? (
                    <p className="sp-note" data-tone="error">
                      {problems[item.id]!.join(" ")}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        <p className="sp-muted">
          كل التعديلات محفوظة كمسودة على الخادم. يمكنك الرجوع لاحقاً وإكمالها.
        </p>
        {message ? (
          <p
            className="sp-note"
            data-tone={message.tone}
            role={message.tone === "error" ? "alert" : "status"}
          >
            {message.text}
          </p>
        ) : null}
        {waiting.length ? (
          <label className="pi-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            راجعتُ الصور والأسعار والكميات، وأريد نشر {waiting.length} منتج في
            المتجر.
          </label>
        ) : null}
        <StickyAction>
          <button
            type="button"
            className="admin-btn admin-btn-secondary"
            onClick={onBack}
          >
            رجوع للتعديل
          </button>
          {waiting.length ? (
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              disabled={!confirmed || busy}
              onClick={publish}
            >
              {busy ? "جارٍ النشر…" : "نشر الدفعة"}
            </button>
          ) : (
            <Link
              className="admin-btn admin-btn-primary"
              href="/admin/products"
              prefetch={false}
            >
              إلى المنتجات
            </Link>
          )}
        </StickyAction>
      </section>
    </div>
  );
}
