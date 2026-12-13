"use server";
import { revalidatePath } from "next/cache";
import { send } from "../api";

export async function setPrice(formData: FormData) {
  const id = String(formData.get("id"));
  const unitPrice = String(formData.get("unitPrice")).trim();
  await send("PATCH", `/admin/products/${id}`, { unitPrice });
  revalidatePath("/products");
}
