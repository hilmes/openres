"use client";

import { type ComponentProps } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { ChevronDown } from "lucide-react";
import type { BookingFixture } from "@/lib/openres/model";
import type { ReviewCommand } from "@/lib/openres/program-review-types";
import styles from "./supporter-desk.module.css";

type Action =
  | ReviewCommand
  | { action: "checkin"; fixtureId: string; side: "home" | "away"; phone: string }
  | { action: "reverse"; id: string }
  | { action: "hold"; fixtureId: string; opensOn: string; minLevel: number }
  | { action: "fulfill"; id: string; time: string }
  | { action: "fulfill"; id: string; externalId: string }
  | { action: "mail"; send: boolean }
  | { action: "mailing"; enabled: boolean }
  | { action: "merge"; id: string; otherId: string; revision: number }
  | { action: "split" | "erase"; id: string; revision: number };
export type ProgramUpdate = { ok: true; due?: number; sent?: number; failed?: number };
export type ProgramAction = (action: Action, announcement: string | ((result: ProgramUpdate) => string)) => Promise<boolean>;

export type ServiceStanding = { tag: string; level: number; attended: number };

export function standingLabel({ tag, level, attended }: ServiceStanding) {
  return `${tag} · Level ${level} · ${attended} prior ${attended === 1 ? "match" : "matches"}`;
}

export function fixtureLabel(fixture: BookingFixture) {
  return `${fixture.home} vs ${fixture.away}`;
}

export function DeskInput({ label, ...props }: ComponentProps<typeof Input> & { label: string; "data-agent-secret"?: boolean }) {
  return (
    <Field className={styles.field}>
      <FieldLabel>{label}</FieldLabel>
      <Input className={styles.control} {...props} />
    </Field>
  );
}

export function DeskSelect({ label, value, onChange, items, placeholder, disabled }: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  items: { value: string; label: string }[];
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Field className={styles.field}>
      <FieldLabel>{label}</FieldLabel>
      <Select items={items} value={value} onValueChange={onChange} disabled={disabled} placeholder={placeholder}>
        <SelectTrigger className={styles.control}>
          <SelectValue className={styles.selectValue} />
          <ChevronDown aria-hidden="true" size={16} />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false} sideOffset={5} className={styles.options}>
          {items.map(item => <SelectItem key={item.value} value={item.value} className={styles.option}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
  );
}

export function ConfirmAction({ label, title, description, confirmLabel, disabled, onConfirm }: {
  label: string;
  title: string;
  description: string;
  confirmLabel: string;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog onOpenChange={(open, details) => {
      if (!open && details.returnValue === "confirm") onConfirm();
    }}>
      <AlertDialogTrigger className={styles.button} disabled={disabled}>{label}</AlertDialogTrigger>
      <AlertDialogBackdrop className={styles.backdrop} />
      <AlertDialogContent className={styles.dialog}>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        <div className={styles.actions}>
          <AlertDialogClose className={styles.button}>Cancel</AlertDialogClose>
          <AlertDialogClose className={styles.button} data-primary value="confirm" data-agent-confirm={description} disabled={disabled}>
            {confirmLabel}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
