"use client";

import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";

import { OfferPrice } from "@/features/catalog/components/offer-price";
import { OptionSelectors } from "@/features/catalog/components/option-selectors";
import { ProductDetailActions } from "@/features/catalog/components/product-detail-actions";
import {
  ProductGallery,
  type GalleryItem,
} from "@/features/catalog/components/product-gallery";
import { ProductMedia } from "@/features/catalog/components/product-media";
import { ProductInformation } from "@/features/catalog/components/product-information";
import { ProductShare } from "@/features/catalog/components/product-share";
import { ProductSpecifications } from "@/features/catalog/components/product-specifications";
import { SellingUnitSelector } from "@/features/catalog/components/selling-unit-selector";
import { VariantSelector } from "@/features/catalog/components/variant-selector";
import {
  offerForSellingUnit,
  priceForQuantity,
} from "@/features/catalog/domain/offer-pricing";
import {
  localizedProductName,
  localizedProductText,
  type Product,
} from "@/features/catalog/domain/product";
import {
  imageScopeLabel,
  resolveImage,
  selectionForImage,
} from "@/features/catalog/domain/product-media";
import {
  adjustedChoices,
  nextSelection,
  packLabel,
  variantForSelection,
  type OptionSelection,
} from "@/features/catalog/domain/product-options";
import {
  formatVariantAttributes,
  isVariantAvailable,
  resolveVariant,
} from "@/features/catalog/domain/product-variant";
import {
  emptyPresentation,
  type ProductPresentation,
} from "@/features/catalog/domain/product-presentation";
import {
  findSellingUnit,
  isSellingUnitPurchasable,
  piecesText,
  sellingUnitAfterVariantChange,
  type SellingUnit,
} from "@/features/catalog/domain/selling-unit";
import { useI18n } from "@/i18n/i18n-provider";
import { formatIls } from "@/shared/lib/format-currency";

// The chosen variant and way of buying are kept in the address for sharing, without asking the server for a new page.
function rememberInAddress(key: "variant" | "unit", value: string | null) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  window.history.replaceState(window.history.state, "", url);
}

function rememberVariant(variantId: string, defaultVariantId: string) {
  rememberInAddress(
    "variant",
    variantId === defaultVariantId ? null : variantId,
  );
}

function rememberUnit(unit: SellingUnit | null) {
  rememberInAddress("unit", unit && !unit.isDefault ? unit.id : null);
}

type ProductDetailPanelProps = {
  product: Product;
  categoryLabel: string;
  initialVariantId?: string | null;
  presentation?: ProductPresentation;
};

type UrlParams = Pick<URLSearchParams, "get">;
const NO_URL_PARAMS: UrlParams = { get: () => null };

/** Reads ?variant and ?unit from the address; render it inside Suspense. */
export function ProductDetailPanel(props: ProductDetailPanelProps) {
  return <ProductDetailPanelView {...props} searchParams={useSearchParams()} />;
}

/**
 * The product page is served from the static cache, so its HTML carries the default choice;
 * ProductDetailPanel then applies the address once the browser takes over.
 */
export function ProductDetailPanelDefault(props: ProductDetailPanelProps) {
  return <ProductDetailPanelView {...props} searchParams={NO_URL_PARAMS} />;
}

function ProductDetailPanelView({
  product,
  categoryLabel,
  initialVariantId,
  presentation = emptyPresentation,
  searchParams,
}: ProductDetailPanelProps & { searchParams: UrlParams }) {
  const { m, locale } = useI18n();
  const initial =
    resolveVariant(
      product.variants,
      searchParams.get("variant") ?? initialVariantId,
    ) ?? product.variants[0]!;
  const options = presentation.options;
  const optionOrder = useMemo(
    () => options.map((option) => option.id),
    [options],
  );
  const selectable = useMemo(
    () =>
      product.variants.map((variant) => ({
        id: variant.id,
        optionValues: presentation.variantOptions[variant.id] ?? {},
        available: isVariantAvailable(variant),
        isDefault: variant.isDefault,
      })),
    [presentation.variantOptions, product.variants],
  );
  const gallery: GalleryItem[] = useMemo(() => {
    const labelOf = (id: string) =>
      product.variants.find((variant) => variant.id === id)?.labelAr ?? null;
    return presentation.gallery.map((image) => ({
      ...image,
      scopeLabel: imageScopeLabel(image, options, labelOf),
    }));
  }, [options, presentation.gallery, product.variants]);
  const initialSelection = presentation.variantOptions[initial.id] ?? {};
  const pickImage = (variantId: string | null, chosen: OptionSelection) =>
    resolveImage(gallery, { variantId, selection: chosen, optionOrder })?.id ??
    null;
  const [initialImageId] = useState(() =>
    pickImage(initial.id, initialSelection),
  );
  const [variantId, setVariantId] = useState(initial.id);
  const [selection, setSelection] = useState<OptionSelection>(initialSelection);
  const [imageId, setImageId] = useState<string | null>(initialImageId);
  const [adjusted, setAdjusted] = useState<string | null>(null);
  // The chosen way of buying, plus its size so an equivalent unit survives a colour or size change.
  const [chosenUnit, setChosenUnit] = useState<{
    id: string;
    unitsPerSale: number;
  } | null>(() => {
    const unit = findSellingUnit(
      initial.sellingUnits,
      searchParams.get("unit"),
    );
    return unit ? { id: unit.id, unitsPerSale: unit.unitsPerSale } : null;
  });

  const optionVariant = options.length
    ? variantForSelection(options, selectable, selection)
    : null;
  // With options, only a complete selection that names one existing variant can be bought.
  const selectedVariant = options.length
    ? (product.variants.find((variant) => variant.id === optionVariant?.id) ??
      null)
    : (product.variants.find((variant) => variant.id === variantId) ?? initial);
  const shown = selectedVariant ?? initial;
  const name = localizedProductName(product, locale);
  const text = localizedProductText(product, locale);
  const available =
    !presentation.incomplete &&
    Boolean(selectedVariant) &&
    isVariantAvailable(selectedVariant!);
  const attributeSummary = options.length
    ? null
    : formatVariantAttributes(shown.attributes);
  const pack = packLabel(presentation.packCounts[shown.id], locale);
  const exactUnit = findSellingUnit(shown.sellingUnits, chosenUnit?.id);
  const sellingUnit: SellingUnit | null =
    exactUnit && isSellingUnitPurchasable(exactUnit)
      ? exactUnit
      : sellingUnitAfterVariantChange(chosenUnit, shown.sellingUnits);
  const priceShown = sellingUnit
    ? {
        priceAgorot: sellingUnit.priceAgorot,
        offer: offerForSellingUnit(sellingUnit, shown.offer),
      }
    : shown;
  const activeImage =
    gallery.find((image) => image.id === imageId) ?? gallery[0] ?? null;

  const shareImage = shown.image.kind === "image" ? shown.image.src : undefined;
  const shareVariant = product.variants.length > 1 ? shown.labelAr : null;
  const shareUnit = sellingUnit
    ? locale === "ar"
      ? sellingUnit.labelAr
      : piecesText(sellingUnit.unitsPerSale, locale)
    : pack;
  const shareDetail = [shareVariant, shareUnit].filter(Boolean).join(" · ");
  // The story leaves out «one piece»: a single piece is what the price already means. A real pack
  // stays, so the customer sees what the price covers.
  const storyDetail = [
    shareVariant,
    sellingUnit && sellingUnit.unitsPerSale <= 1 ? null : shareUnit,
  ]
    .filter(Boolean)
    .join(" · ");

  // The way of buying the customer now sees becomes their choice, so going back never revives an old one.
  function settleUnit(nextVariantId: string | null | undefined) {
    const next = product.variants.find((row) => row.id === nextVariantId);
    if (!next) return;
    const unit = sellingUnitAfterVariantChange(sellingUnit, next.sellingUnits);
    setChosenUnit(
      unit ? { id: unit.id, unitsPerSale: unit.unitsPerSale } : null,
    );
    rememberUnit(unit);
  }

  function chooseUnit(unit: SellingUnit) {
    setChosenUnit({ id: unit.id, unitsPerSale: unit.unitsPerSale });
    rememberUnit(unit);
  }

  function chooseVariant(id: string) {
    settleUnit(id);
    setVariantId(id);
    setImageId(pickImage(id, presentation.variantOptions[id] ?? {}));
    rememberVariant(id, product.defaultVariantId);
  }

  function chooseValue(optionId: string, valueId: string) {
    const next = nextSelection(
      options,
      selectable,
      selection,
      optionId,
      valueId,
    );
    const match = variantForSelection(options, selectable, next);
    const changed = adjustedChoices(options, selection, next, optionId);
    setAdjusted(changed.length ? m.catalog.adjustedChoices(changed) : null);
    setSelection(next);
    setImageId(pickImage(match?.id ?? null, next));
    if (match) rememberVariant(match.id, product.defaultVariantId);
    settleUnit(match?.id);
  }

  // Tapping a colour or variant picture selects exactly what it shows; a shared picture only changes the view.
  function chooseImage(image: GalleryItem) {
    setImageId(image.id);
    const picked = selectionForImage(image, options, selectable, selection);
    if (picked.kind === "none") return;
    settleUnit(picked.variantId);
    if (options.length) setSelection(picked.selection);
    else setVariantId(picked.variantId);
    rememberVariant(picked.variantId, product.defaultVariantId);
  }

  // Every photographed product uses the same gallery, with its information under the photos on wide screens.
  const describedBelow = gallery.length > 0;
  const description = (
    <>
      <ProductInformation
        description={text.description}
        usageNotes={text.usageNotes}
      />
      <ProductSpecifications specifications={product.specifications} />
    </>
  );

  return (
    <article
      className={
        describedBelow
          ? "product-detail product-detail--described"
          : "product-detail"
      }
    >
      {gallery.length > 0 ? (
        <ProductGallery
          images={gallery}
          activeId={activeImage?.id ?? null}
          priorityId={initialImageId}
          label={m.catalog.galleryLabel(name)}
          onSelect={chooseImage}
        />
      ) : (
        <ProductMedia
          product={product}
          image={
            gallery[0]
              ? {
                  kind: "image",
                  src: gallery[0].src,
                  alt: gallery[0].alt,
                  width: gallery[0].width,
                  height: gallery[0].height,
                }
              : shown.image
          }
          className="product-detail-media"
          sizes="(min-width: 768px) 45vw, 100vw"
          priority
          enableZoom
        />
      )}
      <div className="product-detail-content">
        <h1>
          <bdi dir="auto">{name}</bdi>
        </h1>
        <p className="product-detail-meta">
          {product.brand ? (
            <>
              <bdi dir="auto">{product.brand}</bdi>
              {" · "}
            </>
          ) : null}
          {categoryLabel}
        </p>
        <div className="detail-price-status">
          <p className="availability-status" data-available={available}>
            {presentation.incomplete
              ? m.catalog.statusIncomplete
              : !selectedVariant
                ? m.catalog.statusChooseOptions
                : available
                  ? m.catalog.statusAvailable
                  : m.catalog.statusUnavailable}
          </p>
          <OfferPrice className="product-detail-price" variant={priceShown} />
        </div>
        {options.length ? (
          <OptionSelectors
            options={options}
            variants={selectable}
            selection={selection}
            onSelect={chooseValue}
          />
        ) : null}
        {options.length && adjusted ? (
          <p className="variant-adjusted-note" role="status">
            {adjusted}
          </p>
        ) : null}
        {options.length ? null : (
          <VariantSelector
            variants={product.variants}
            selectedVariantId={shown.id}
            onSelect={chooseVariant}
          />
        )}
        {attributeSummary ? (
          <p className="cart-line-variant">{attributeSummary}</p>
        ) : null}
        {pack ? <p className="cart-line-variant">{pack}</p> : null}
        {selectedVariant ? (
          <SellingUnitSelector
            units={shown.sellingUnits}
            selectedId={sellingUnit?.id ?? null}
            offer={shown.offer}
            onSelect={chooseUnit}
          />
        ) : null}
        <ProductDetailActions
          product={product}
          variantId={
            presentation.incomplete ? shown.id : (selectedVariant?.id ?? null)
          }
          sellingUnit={sellingUnit}
          available={available}
          resolveVariantId={() =>
            options.length
              ? (variantForSelection(options, selectable, selection)?.id ??
                null)
              : variantId
          }
        />
        <ProductShare
          name={name}
          detail={shareDetail}
          storyDetail={storyDetail}
          price={formatIls(priceForQuantity(priceShown, 1).unitPriceAgorot)}
          photo={activeImage?.src ?? shareImage}
          variantId={shown.id === product.defaultVariantId ? null : shown.id}
          unitId={sellingUnit && !sellingUnit.isDefault ? sellingUnit.id : null}
        />
        {describedBelow ? null : description}
      </div>
      {describedBelow ? (
        <div className="product-detail-below">{description}</div>
      ) : null}
    </article>
  );
}
