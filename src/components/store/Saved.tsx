"use client";

import { Heart } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { Product } from "@/lib/domain/types";
import { syncSaved, toggleSavedProduct, useSaved } from "@/lib/wishlist/store";
import { savedProductsAction } from "@/server/actions/wishlist";
import { buttonClass } from "@/components/ui/button";
import { ProductGrid } from "./ProductCard";
import { useStore } from "./StoreProvider";

/* ------------------------------------------------------------ heart button */

export function SaveButton({
  productId,
  productName,
  variant = "card",
}: {
  productId: string;
  productName: string;
  variant?: "card" | "page";
}) {
  const { t } = useStore();
  const { ids, hydrated } = useSaved();
  const saved = hydrated && ids.includes(productId.toLowerCase());
  const label = saved ? t.saved.unsaveLabel(productName) : t.saved.saveLabel(productName);

  if (variant === "page") {
    return (
      <button
        type="button"
        onClick={() => toggleSavedProduct(productId)}
        aria-pressed={saved}
        aria-label={label}
        title={label}
        className="grid size-14 shrink-0 place-items-center rounded-[var(--radius-control)] border border-line-strong text-ink hover:border-ink"
        data-testid="save-product"
      >
        <Heart size={20} strokeWidth={1.8} className={saved ? "fill-accent text-accent" : ""} />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => toggleSavedProduct(productId)}
      aria-pressed={saved}
      aria-label={label}
      title={label}
      className="grid size-9 place-items-center rounded-full bg-paper/90 text-ink shadow-sm backdrop-blur hover:bg-paper"
      data-testid="save-product"
    >
      <Heart size={17} strokeWidth={1.9} className={saved ? "fill-accent text-accent" : ""} />
    </button>
  );
}

/* ------------------------------------------------------------- header link */

export function SavedLink() {
  const { t } = useStore();
  const { ids, hydrated } = useSaved();
  const count = hydrated ? ids.length : 0;
  return (
    <Link
      href="/saved"
      className="relative grid size-11 place-items-center rounded-full hover:bg-canvas"
      aria-label={t.saved.link(count)}
      title={t.saved.title}
      data-testid="saved-link"
    >
      <Heart size={20} strokeWidth={1.8} />
      {count > 0 && (
        <span className="price absolute end-0.5 top-0.5 grid min-w-5 place-items-center rounded-full bg-ink px-1 text-[0.68rem] font-bold leading-5 text-paper">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </Link>
  );
}

/* -------------------------------------------------------------------- sync */

/** Lines the saved list up with the shopper session, once per visit and on log-in/out. */
export function SavedSync({ signedIn }: { signedIn: boolean }) {
  useEffect(() => {
    void syncSaved(signedIn);
  }, [signedIn]);
  return null;
}

/* -------------------------------------------------------------- saved page */

export function SavedList({ accounts }: { accounts: boolean }) {
  const { t, config } = useStore();
  const { ids, account, hydrated } = useSaved();
  const key = ids.join(",");
  const [loaded, setLoaded] = useState<{ key: string; products: Product[] } | null>(null);

  useEffect(() => {
    if (!hydrated || !key) return;
    let cancelled = false;
    savedProductsAction(key.split(","))
      .then((products) => {
        if (!cancelled) setLoaded({ key, products });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, products: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [key, hydrated]);

  // Keep showing the last list while a change loads, minus anything just removed.
  const products = (loaded?.products ?? []).filter((product) => ids.includes(product.id.toLowerCase()));
  const loading = !hydrated || (key !== "" && loaded === null);

  return (
    <div data-testid="saved-page">
      <p className="mt-2 text-sm text-ink-2">
        {account ? t.saved.introAccount : t.saved.introGuest}
        {!account && accounts && hydrated && (
          <>
            {" "}
            <Link href="/account/login?next=/saved" className="font-semibold underline underline-offset-4">
              {t.saved.logIn}
            </Link>
          </>
        )}
      </p>

      <div className="mt-8">
        {loading ? (
          <p className="text-sm text-ink-3">{t.saved.loading}</p>
        ) : products.length === 0 ? (
          <div className="rounded-card border border-line bg-paper px-6 py-14 text-center">
            <Heart size={26} strokeWidth={1.6} className="mx-auto text-ink-3" />
            <p className="mt-4 font-semibold">{t.saved.empty}</p>
            <p className="mt-1 text-sm text-ink-2">{t.saved.emptyHint}</p>
            <Link href="/shop" className={buttonClass({ variant: "outline", className: "mt-6" })}>
              {t.saved.browse}
            </Link>
          </div>
        ) : (
          <ProductGrid products={products} money={config.money} t={t} />
        )}
      </div>
    </div>
  );
}
