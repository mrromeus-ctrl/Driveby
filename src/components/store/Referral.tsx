"use client";

import { Check, Copy, Share2, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { rememberReferral } from "@/lib/referral";
import { useStore } from "./StoreProvider";

/** Remembers the code in a shared link (?ref=CODE) for the checkout. */
export function ReferralCapture() {
  useEffect(() => {
    rememberReferral(new URLSearchParams(window.location.search).get("ref"));
  }, []);
  return null;
}

/** The account page's "Refer a friend" card: the code, and a link to share. */
export function ReferralCard({ code, link, percent, points }: { code: string; link: string; percent: number; points: number }) {
  const { t, config } = useStore();
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    // Known only in the browser; shown after the first paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCanShare(typeof navigator.share === "function");
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  async function share() {
    try {
      await navigator.share({ text: t.referral.shareText(config.storeName, percent), url: link });
    } catch {
      // Closed the share sheet.
    }
  }

  return (
    <div className="rounded-card border border-line p-5" data-testid="referral">
      <h2 className="flex items-center gap-2 font-semibold">
        <UserPlus size={17} strokeWidth={1.8} /> {t.referral.title}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-2">{t.referral.text(percent, points)}</p>
      <p className="mt-4 text-xs font-medium text-ink-3">{t.referral.codeLabel}</p>
      <p className="mt-1 font-mono text-2xl font-semibold tracking-[0.15em]" dir="ltr" data-testid="referral-code">
        {code}
      </p>
      <p className="mt-2 truncate text-xs text-ink-3" dir="ltr">
        {link}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={copy}
          className="inline-flex h-10 items-center gap-2 rounded-full border border-line-strong px-4 text-sm font-semibold hover:border-ink"
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
          {copied ? t.referral.copied : t.referral.copy}
        </button>
        {canShare && (
          <button
            type="button"
            onClick={share}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-paper hover:opacity-90"
          >
            <Share2 size={15} /> {t.referral.share}
          </button>
        )}
      </div>
    </div>
  );
}
