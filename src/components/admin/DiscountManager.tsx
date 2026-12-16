"use client";

import { Plus, TicketPercent } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { describeDiscount, type DiscountCode, type DiscountKind } from "@/lib/domain/discounts";
import { formatMoney, type MoneyFormat } from "@/lib/domain/money";
import { deleteDiscountAction, saveDiscountAction } from "@/server/actions/admin";
import { ConfirmButton, EmptyState, Modal, Panel, Pill, SelectField, TextField, Toggle, useToast } from "./ui";

/**
 * The Discounts page: a list of codes, and a dialog to create or edit one.
 * Every limit is optional; the database enforces them as orders come in.
 */

type Draft = {
  code: string;
  kind: DiscountKind;
  value: string;
  minSubtotal: string;
  /** yyyy-mm-dd, the last day the code works (until midnight, this computer's time). */
  expiresOn: string;
  maxUses: string;
  oncePerCustomer: boolean;
  active: boolean;
};

const EMPTY: Draft = {
  code: "",
  kind: "percent",
  value: "10",
  minSubtotal: "",
  expiresOn: "",
  maxUses: "",
  oncePerCustomer: false,
  active: true,
};

function localDay(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function draftOf(code: DiscountCode): Draft {
  return {
    code: code.code,
    kind: code.kind,
    value: code.kind === "free_shipping" ? "" : String(code.value),
    minSubtotal: code.minSubtotal === null ? "" : String(code.minSubtotal),
    expiresOn: code.expiresAt ? localDay(code.expiresAt) : "",
    maxUses: code.maxUses === null ? "" : String(code.maxUses),
    oncePerCustomer: code.oncePerCustomer,
    active: code.active,
  };
}

export function statusOf(code: DiscountCode, now = new Date()): { label: string; tone: "success" | "muted" | "warning" } {
  if (!code.active) return { label: "Paused", tone: "muted" };
  if (code.expiresAt && new Date(code.expiresAt) <= now) return { label: "Expired", tone: "muted" };
  if (code.maxUses !== null && code.uses >= code.maxUses) return { label: "Used up", tone: "warning" };
  return { label: "Active", tone: "success" };
}

export function DiscountManager({
  codes,
  money,
  preview = false,
}: {
  codes: DiscountCode[];
  money: MoneyFormat;
  preview?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const format = (amount: number) => formatMoney(amount, money, "full");
  const date = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

  const open = (id: string | null, draft: Draft) => {
    setErrors({});
    setEditing({ id, draft });
  };
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setEditing((current) => (current ? { ...current, draft: { ...current.draft, [key]: value } } : current));
    setErrors((current) => ({ ...current, [key === "expiresOn" ? "expiresAt" : key]: "" }));
  };

  async function save() {
    if (!editing) return;
    const { draft } = editing;
    setSaving(true);
    const result = await saveDiscountAction(editing.id, {
      code: draft.code,
      kind: draft.kind,
      value: draft.value,
      minSubtotal: draft.minSubtotal,
      // The code works through the whole last day.
      expiresAt: draft.expiresOn ? new Date(`${draft.expiresOn}T23:59:59`).toISOString() : "",
      maxUses: draft.maxUses,
      oncePerCustomer: draft.oncePerCustomer,
      active: draft.active,
    });
    setSaving(false);
    if (!result.ok) {
      setErrors(result.fieldErrors ?? {});
      toast("danger", result.error);
      return;
    }
    toast("success", editing.id ? `${result.data.code} saved` : `${result.data.code} created`);
    setEditing(null);
    router.refresh();
  }

  async function remove(id: string, code: string) {
    const result = await deleteDiscountAction(id);
    if (!result.ok) {
      toast("danger", result.error);
      return;
    }
    toast("success", `${code} deleted`);
    setEditing(null);
    router.refresh();
  }

  const draft = editing?.draft;

  return (
    <>
      <div className="mb-4 flex justify-end">
        <button type="button" className={buttonClass()} onClick={() => open(null, EMPTY)} disabled={preview} data-testid="new-discount">
          <Plus size={16} /> New code
        </button>
      </div>

      <Panel padded={false}>
        {codes.length === 0 ? (
          <EmptyState
            icon={<TicketPercent size={20} />}
            title="No discount codes yet"
            action={
              <button type="button" className={buttonClass()} onClick={() => open(null, EMPTY)} disabled={preview}>
                Create your first code
              </button>
            }
          >
            Make a code like WELCOME10 for 10% off, share it with customers, and they enter it at checkout. The
            code field only shows at checkout while at least one code is active.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {codes.map((code) => {
              const status = statusOf(code);
              const limits = [
                code.minSubtotal !== null ? `Orders over ${format(code.minSubtotal)}` : null,
                code.expiresAt ? `Until ${date.format(new Date(code.expiresAt))}` : null,
                code.oncePerCustomer ? "Once per customer" : null,
              ].filter(Boolean);
              return (
                <li key={code.id}>
                  <button
                    type="button"
                    onClick={() => open(code.id, draftOf(code))}
                    className="flex w-full items-center gap-4 px-5 py-3.5 text-start hover:bg-canvas"
                    data-testid="discount-row"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold">{code.code}</span>
                        <Pill tone={status.tone}>{status.label}</Pill>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-ink-3">
                        {[describeDiscount(code, format), ...limits].join(" · ")}
                      </span>
                    </span>
                    <span className="shrink-0 text-end text-sm">
                      <span className="price font-medium">{code.uses}</span>
                      <span className="text-ink-3">{code.maxUses !== null ? ` / ${code.maxUses}` : ""} used</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Modal
        open={editing !== null}
        onClose={() => !saving && setEditing(null)}
        title={editing?.id ? `Edit ${editing.draft.code}` : "New discount code"}
        footer={
          editing && (
            <>
              {editing.id && (
                <ConfirmButton
                  title={`Delete ${editing.draft.code}?`}
                  description="Shoppers can no longer use it. Orders that already used it keep their discount."
                  confirmLabel="Delete code"
                  onConfirm={() => remove(editing.id as string, editing.draft.code)}
                  variant="ghost"
                  className="me-auto text-danger"
                  disabled={preview || saving}
                >
                  Delete
                </ConfirmButton>
              )}
              <button type="button" className={buttonClass({ variant: "ghost" })} onClick={() => setEditing(null)} disabled={saving}>
                Cancel
              </button>
              <button type="button" className={buttonClass()} onClick={save} disabled={saving || preview} data-testid="save-discount">
                {saving ? "Saving…" : "Save"}
              </button>
            </>
          )
        }
      >
        {draft && (
          <div className="grid gap-5">
            <TextField
              label="Code"
              hint="What shoppers type at checkout. Letters, numbers, - and _; capitals are added for you."
              value={draft.code}
              onChange={(event) => set("code", event.target.value.toUpperCase())}
              error={errors.code}
              maxLength={30}
              autoCapitalize="characters"
              spellCheck={false}
              className="font-mono"
              data-testid="discount-code"
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField label="Discount" value={draft.kind} onChange={(event) => set("kind", event.target.value as DiscountKind)}>
                <option value="percent">Percent off the products</option>
                <option value="amount">Amount off the products</option>
                <option value="free_shipping">Free delivery</option>
              </SelectField>
              {draft.kind !== "free_shipping" && (
                <TextField
                  label={draft.kind === "percent" ? "Percent off" : "Amount off"}
                  value={draft.value}
                  onChange={(event) => set("value", event.target.value)}
                  error={errors.value}
                  inputMode="decimal"
                  suffix={draft.kind === "percent" ? "%" : money.currency}
                  data-testid="discount-value"
                />
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField
                label="Minimum order"
                optional
                value={draft.minSubtotal}
                onChange={(event) => set("minSubtotal", event.target.value)}
                error={errors.minSubtotal}
                inputMode="decimal"
                suffix={money.currency}
              />
              <TextField
                label="Last day"
                optional
                type="date"
                value={draft.expiresOn}
                onChange={(event) => set("expiresOn", event.target.value)}
                error={errors.expiresAt}
              />
              <TextField
                label="Total uses"
                optional
                value={draft.maxUses}
                onChange={(event) => set("maxUses", event.target.value)}
                error={errors.maxUses}
                inputMode="numeric"
                hint={editing?.id ? undefined : "Leave empty for no limit."}
              />
            </div>
            <Toggle
              checked={draft.oncePerCustomer}
              onChange={(value) => set("oncePerCustomer", value)}
              label="Once per customer"
              description="Each account, email address and phone number can use it once. A cancelled order gives the use back."
            />
            <Toggle
              checked={draft.active}
              onChange={(value) => set("active", value)}
              label="Active"
              description="Turn off to pause the code without deleting it."
            />
          </div>
        )}
      </Modal>
    </>
  );
}
