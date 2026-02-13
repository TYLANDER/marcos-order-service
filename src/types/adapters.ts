import type { OrderType as SharedOrderType } from "./shared";

/** Local PascalCase order types used at API boundaries */
export type LocalOrderType = "Delivery" | "Pickup" | "DineIn";

const toSharedMap: Record<LocalOrderType, SharedOrderType> = {
  Delivery: "delivery",
  Pickup: "pickup",
  DineIn: "dine_in",
};

const fromSharedMap: Record<SharedOrderType, LocalOrderType> = {
  delivery: "Delivery",
  pickup: "Pickup",
  dine_in: "DineIn",
};

export function toSharedOrderType(local: LocalOrderType): SharedOrderType {
  return toSharedMap[local];
}

export function fromSharedOrderType(shared: SharedOrderType): LocalOrderType {
  return fromSharedMap[shared];
}
