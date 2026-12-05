import { useMemo } from "react";
import {
  PERSIAN_MONTHS,
  gregorianToJalali,
  jalaliBoundaryToIso,
  jalaliMonthLength,
  jalaliToIso,
  toPersianDigits,
} from "../lib/jalali";
import type { OccurredPrecision } from "../types";

export interface JalaliSelection {
  precision: OccurredPrecision;
  jy: number;
  jm: number;
  jd: number;
}

export function buildJalaliSelection(isoString?: string, precision?: OccurredPrecision): JalaliSelection {
  const baseDate = isoString ? new Date(isoString) : new Date();
  const jalali = gregorianToJalali(baseDate);
  return {
    precision: precision && precision !== "exact" ? precision : "day",
    jy: jalali.jy,
    jm: jalali.jm,
    jd: jalali.jd,
  };
}

export function selectionToOccurredPayload(selection: JalaliSelection): {
  occurred_at: string;
  occurred_precision: OccurredPrecision;
} {
  const maxDay = jalaliMonthLength(selection.jy, selection.jm);
  const safeDay = Math.min(selection.jd, maxDay);
  const targetMonth = selection.precision === "year" ? 7 : selection.jm;
  const targetDay = selection.precision === "day" || selection.precision === "exact" ? safeDay : 15;
  return {
    occurred_at: jalaliToIso(selection.jy, targetMonth, targetDay),
    occurred_precision: selection.precision,
  };
}

export function selectionToRangeBoundaryIso(
  selection: JalaliSelection,
  boundary: "start" | "end"
): string {
  const targetMonth =
    selection.precision === "year" ? (boundary === "start" ? 1 : 12) : selection.jm;
  const maxDay = jalaliMonthLength(selection.jy, targetMonth);
  const targetDay =
    selection.precision === "day" || selection.precision === "exact"
      ? Math.min(selection.jd, maxDay)
      : boundary === "start"
        ? 1
        : maxDay;
  return jalaliBoundaryToIso(selection.jy, targetMonth, targetDay, boundary);
}

interface JalaliDateFieldsProps {
  value: JalaliSelection;
  onChange: (next: JalaliSelection) => void;
  allowExact?: boolean;
}

export function JalaliDateFields({ value, onChange, allowExact = false }: JalaliDateFieldsProps) {
  const currentYear = useMemo(() => gregorianToJalali(new Date()).jy, []);
  const yearOptions = useMemo(() => {
    const years: number[] = [];
    for (let y = currentYear; y >= 1360; y -= 1) {
      years.push(y);
    }
    return years;
  }, [currentYear]);

  const maxDay = jalaliMonthLength(value.jy, value.jm);
  const safeDay = Math.min(value.jd, maxDay);
  const dayOptions = useMemo(() => Array.from({ length: maxDay }, (_, i) => i + 1), [maxDay]);

  return (
    <div className="jalali-picker">
      <div className="precision-row">
        <label className="mini-field">
          <span className="mini-label">دقت</span>
          <select
            className="select-input"
            value={value.precision}
            onChange={(e) =>
              onChange({ ...value, precision: e.target.value as OccurredPrecision })
            }
          >
            {allowExact && <option value="exact">تاریخ و ساعت</option>}
            <option value="day">روز دقیق</option>
            <option value="month">فقط ماه و سال</option>
            <option value="year">فقط سال</option>
          </select>
        </label>

        <label className="mini-field">
          <span className="mini-label">سال</span>
          <select
            className="select-input"
            value={value.jy}
            onChange={(e) => onChange({ ...value, jy: Number(e.target.value) })}
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                {toPersianDigits(y)}
              </option>
            ))}
          </select>
        </label>

        {value.precision !== "year" && (
          <label className="mini-field">
            <span className="mini-label">ماه</span>
            <select
              className="select-input"
              value={value.jm}
              onChange={(e) => onChange({ ...value, jm: Number(e.target.value) })}
            >
              {PERSIAN_MONTHS.map((name, idx) => (
                <option key={name} value={idx + 1}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}

        {(value.precision === "day" || value.precision === "exact") && (
          <label className="mini-field">
            <span className="mini-label">روز</span>
            <select
              className="select-input"
              value={safeDay}
              onChange={(e) => onChange({ ...value, jd: Number(e.target.value) })}
            >
              {dayOptions.map((day) => (
                <option key={day} value={day}>
                  {toPersianDigits(day)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}
