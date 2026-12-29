import { redirect } from "next/navigation";

/** The single-photo page now uses the same faithful cut-out flow as «أضف منتجات بالصور». */
export default function AdminProductPhotoPage() {
  redirect("/admin/products/new/batch");
}
