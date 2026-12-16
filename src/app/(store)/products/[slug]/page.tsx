import { Banknote, Landmark, Truck } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { WhatsAppIcon } from "@/components/icons/brands";
import { Container, ProductRow } from "@/components/store/HomeSections";
import { ProductView } from "@/components/store/ProductView";
import { ReviewForm, Stars } from "@/components/store/Reviews";
import { RichText } from "@/components/store/RichText";
import { buttonClass } from "@/components/ui/button";
import { sortProducts, storefrontProducts } from "@/lib/domain/catalog-query";
import { formatMoney } from "@/lib/domain/money";
import { ratingBreakdown } from "@/lib/domain/reviews";
import { isVariantInStock, primaryImage } from "@/lib/domain/product";
import { enabledCheckoutMethods, moneyFormatOf } from "@/lib/domain/settings";
import type { Product } from "@/lib/domain/types";
import { getDictionary } from "@/lib/i18n";
import { siteOrigin } from "@/server/request";
import { productReviews } from "@/server/reviews";
import { getStorefront } from "@/server/storefront";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ variant?: string | string[] }> };

async function load(slug: string) {
  const data = await getStorefront();
  const visible = storefrontProducts(data.catalog);
  const product =
    visible.find((candidate) => candidate.slug === slug) ??
    data.catalog.products.find((candidate) => candidate.slug === slug && candidate.status === "archived") ??
    null;
  return { ...data, product, visible };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { product } = await load((await params).slug);
  if (!product) return {};
  const image = primaryImage(product);
  const description = product.seoDescription || product.summary || product.description.slice(0, 160);
  return {
    title: product.seoTitle || product.name,
    description,
    alternates: { canonical: `/products/${product.slug}` },
    openGraph: {
      type: "website",
      title: product.name,
      description,
      images: image ? [{ url: image.url, width: image.width ?? undefined, height: image.height ?? undefined }] : undefined,
    },
    robots: product.status === "archived" ? { index: false, follow: true } : undefined,
  };
}

function related(product: Product, pool: Product[]): Product[] {
  const others = pool.filter((candidate) => candidate.id !== product.id);
  const score = (candidate: Product) =>
    (candidate.categoryId === product.categoryId ? 2 : 0) +
    candidate.collectionIds.filter((id) => product.collectionIds.includes(id)).length;
  return sortProducts(others)
    .map((candidate) => ({ candidate, score: score(candidate) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((entry) => entry.candidate);
}

export default async function ProductPage({ params, searchParams }: Props) {
  const { settings, catalog, product, visible } = await load((await params).slug);
  const { variant } = await searchParams;
  if (!product) notFound();

  const t = getDictionary(settings.store.language);
  const money = moneyFormatOf(settings);
  const origin = await siteOrigin(settings);
  const category = catalog.categories.find((candidate) => candidate.id === product.categoryId) ?? null;
  const alternatives = related(product, visible);

  if (product.status === "archived") {
    const image = primaryImage(product);
    return (
      <Container className="pt-10">
        <div className="mx-auto grid max-w-4xl items-center gap-8 rounded-card border border-line p-6 sm:grid-cols-[12rem_1fr] sm:p-8">
          {image && (
            <div className="relative aspect-[4/5] overflow-hidden rounded-[calc(var(--radius-card)*0.7)] bg-tile opacity-80">
              <Image src={image.url} alt={product.name} fill sizes="12rem" className="object-cover grayscale-[40%]" />
            </div>
          )}
          <div>
            <p className="eyebrow">{product.name}</p>
            <h1 className="display mt-3 text-2xl sm:text-3xl">{t.product.noLongerAvailable}</h1>
            <p className="mt-3 text-ink-2">{t.product.noLongerAvailableText}</p>
            <Link href="/shop" className={buttonClass({ variant: "dark", className: "mt-6" })}>
              {t.notFound.cta}
            </Link>
          </div>
        </div>
        <ProductRow title={t.product.related} products={alternatives} money={money} t={t} />
      </Container>
    );
  }

  /* --------------------------------------------------- structured data */
  const prices = product.variants.map((variant) => variant.price);
  const reviews = await productReviews(product.id);
  const available = product.variants.some((variant) => isVariantInStock(product, variant));
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.summary || product.description,
    image: product.images.map((image) => new URL(image.url, origin).toString()),
    sku: product.variants[0]?.sku || undefined,
    brand: { "@type": "Brand", name: settings.store.name },
    offers: {
      "@type": "AggregateOffer",
      priceCurrency: settings.store.currency,
      lowPrice: Math.min(...prices),
      highPrice: Math.max(...prices),
      offerCount: product.variants.length,
      availability: available ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      url: `${origin}/products/${product.slug}`,
    },
    ...(reviews && reviews.summary.count > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: reviews.summary.average,
            reviewCount: reviews.summary.count,
            bestRating: 5,
            worstRating: 1,
          },
        }
      : {}),
  };
  const reviewDate = new Intl.DateTimeFormat(money.locale, { dateStyle: "medium" });

  /* ---------------------------------------------- delivery and payment */
  const threshold = settings.shipping.freeShippingThreshold;
  const methods = enabledCheckoutMethods(settings);

  return (
    <>
      <script
        type="application/ld+json"
        // JSON.stringify output with "<" escaped cannot break out of the tag.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      <Container className="pt-4 sm:pt-8">
        <nav aria-label="Breadcrumb" className="mb-5 hidden text-sm text-ink-3 sm:block">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href="/" className="hover:text-ink">
                {t.common.home}
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li>
              <Link href="/shop" className="hover:text-ink">
                {t.nav.shop}
              </Link>
            </li>
            {category && (
              <>
                <li aria-hidden="true">/</li>
                <li>
                  <Link href={`/categories/${category.slug}`} className="hover:text-ink">
                    {category.name}
                  </Link>
                </li>
              </>
            )}
          </ol>
        </nav>

        <ProductView
          // A different `?variant=` (a bag link on this same page) starts over.
          key={`${product.id}:${typeof variant === "string" ? variant : ""}`}
          product={product}
          productUrl={`${origin}/products/${product.slug}`}
          category={category ? { name: category.name, slug: category.slug } : null}
          variantId={typeof variant === "string" ? variant : null}
        >
          <div className="mt-10 space-y-10">
            {product.description && (
              <section>
                <h2 className="eyebrow mb-3">{t.product.description}</h2>
                <RichText text={product.description} />
              </section>
            )}

            {product.specs.length > 0 && (
              <section>
                <h2 className="eyebrow mb-3">{t.product.details}</h2>
                <dl className="divide-y divide-line border-y border-line text-sm">
                  {product.specs.map((spec) => (
                    <div key={spec.label} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-4 py-3">
                      <dt className="text-ink-3">{spec.label}</dt>
                      <dd>{spec.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            <section className="rounded-card bg-canvas p-5 text-sm">
              <h2 className="eyebrow mb-4">{t.product.deliveryTitle}</h2>
              <ul className="space-y-3">
                {settings.shipping.methods.map((method) => (
                  <li key={method.id} className="flex gap-3">
                    <Truck size={18} strokeWidth={1.6} className="mt-0.5 shrink-0" />
                    <span>
                      <span className="font-medium">{method.name}</span>
                      <span className="price ms-2 text-ink-2">
                        {method.price > 0 ? formatMoney(method.price, money) : t.checkout.free}
                      </span>
                      {method.description && <span className="block text-ink-3">{method.description}</span>}
                    </span>
                  </li>
                ))}
                {threshold && (
                  <li className="ps-[1.875rem] font-medium">
                    {t.highlights.freeShippingOver(formatMoney(threshold, money))}
                  </li>
                )}
                {methods.map((method) => (
                  <li key={method} className="flex gap-3">
                    {method === "cod" ? (
                      <Banknote size={18} strokeWidth={1.6} className="mt-0.5 shrink-0" />
                    ) : method === "bank_transfer" ? (
                      <Landmark size={18} strokeWidth={1.6} className="mt-0.5 shrink-0" />
                    ) : (
                      <WhatsAppIcon size={17} className="mt-0.5 shrink-0" />
                    )}
                    <span>
                      {method === "cod" ? t.highlights.cod : method === "bank_transfer" ? t.highlights.bank : t.highlights.whatsapp}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </ProductView>
      </Container>

      {reviews && (
        <Container className="pt-16">
          <section id="reviews" aria-labelledby="reviews-title" className="border-t border-line pt-10" data-testid="reviews">
            <div className="grid gap-10 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-14">
              <div>
                <h2 id="reviews-title" className="display text-2xl">
                  {t.reviews.title}
                </h2>
                {reviews.summary.count > 0 ? (
                  <>
                    <p className="mt-4 flex items-center gap-3">
                      <span className="display text-4xl">{reviews.summary.average.toFixed(1)}</span>
                      <span>
                        <Stars rating={reviews.summary.average} label={t.reviews.average(reviews.summary.average.toFixed(1))} />
                        <span className="block text-sm text-ink-3">{t.reviews.count(reviews.summary.count)}</span>
                      </span>
                    </p>
                    <ul className="mt-5 space-y-1.5 text-sm">
                      {ratingBreakdown(reviews.ratings).map((row) => (
                        <li key={row.stars} className="flex items-center gap-3">
                          <span className="w-14 shrink-0 text-ink-2">{t.reviews.stars(row.stars)}</span>
                          <span className="h-2 flex-1 overflow-hidden rounded-full bg-canvas">
                            <span
                              className="block h-full rounded-full bg-accent"
                              style={{ width: `${(row.count / reviews.summary.count) * 100}%` }}
                            />
                          </span>
                          <span className="w-6 text-end font-mono text-xs text-ink-3">{row.count}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-ink-3">{t.reviews.empty}</p>
                )}
                <div className="mt-6">
                  <ReviewForm productId={product.id} />
                </div>
              </div>
              {reviews.reviews.length > 0 && (
                <ul className="divide-y divide-line">
                  {reviews.reviews.map((review) => (
                    <li key={review.id} className="py-5 first:pt-0">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <Stars rating={review.rating} size={15} label={t.reviews.stars(review.rating)} />
                        <span className="text-sm font-semibold">{review.author}</span>
                        <span className="text-xs font-medium text-accent-text">{t.reviews.verified}</span>
                        <span className="text-xs text-ink-3">{reviewDate.format(new Date(review.createdAt))}</span>
                      </div>
                      {review.body && <p className="mt-2 whitespace-pre-line text-[0.95rem] leading-relaxed text-ink-2">{review.body}</p>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </Container>
      )}

      <ProductRow title={t.product.related} products={alternatives} money={money} t={t} />
    </>
  );
}
