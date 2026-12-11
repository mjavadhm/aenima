from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

PERSIAN_MONTHS: tuple[str, ...] = (
    "فروردین",
    "اردیبهشت",
    "خرداد",
    "تیر",
    "مرداد",
    "شهریور",
    "مهر",
    "آبان",
    "آذر",
    "دی",
    "بهمن",
    "اسفند",
)

_JALALI_BREAKS = (
    -61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192,
    2262, 2324, 2394, 2456, 3178,
)

try:
    TEHRAN_TZ = ZoneInfo("Asia/Tehran")
except ZoneInfoNotFoundError:  # pragma: no cover - container fallback
    TEHRAN_TZ = timezone(timedelta(hours=3, minutes=30))  # type: ignore[assignment]


@dataclass(frozen=True)
class JalaliPeriod:
    """Jalali month or week bucket metadata with exact UTC boundaries."""

    key: str
    label: str
    sort_value: int
    start_at: datetime
    end_at: datetime


def to_persian_digits(value: int | str) -> str:
    """Convert ASCII digits into Persian numerals."""
    return str(value).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))


def as_utc(value: datetime) -> datetime:
    """Normalize a naive or timezone-aware datetime to UTC."""
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _div(a: int, b: int) -> int:
    # Match JS Math.trunc(a / b) so negative intermediate values stay identical to jalali.ts
    return int(a / b)


def _mod(a: int, b: int) -> int:
    return a - _div(a, b) * b


def _jal_cal(jy: int) -> tuple[int, int, int]:
    gy = jy + 621
    leap_j = -14
    jp = _JALALI_BREAKS[0]
    jump = 0

    for jm in _JALALI_BREAKS[1:]:
        jump = jm - jp
        if jy < jm:
            break
        leap_j += _div(jump, 33) * 8 + _div(_mod(jump, 33), 4)
        jp = jm

    n = jy - jp
    leap_j += _div(n, 33) * 8 + _div(_mod(n, 33) + 3, 4)
    if _mod(jump, 33) == 4 and (jump - n) == 4:
        leap_j += 1

    leap_g = _div(gy, 4) - _div((_div(gy, 100) + 1) * 3, 4) - 150
    march = 20 + leap_j - leap_g

    if (jump - n) < 6:
        n = n - jump + _div(jump + 4, 33) * 33
    leap = _mod(_mod(n + 1, 33) - 1, 4)
    if leap == -1:
        leap = 4

    return leap, gy, march


def _g2d(gy: int, gm: int, gd: int) -> int:
    d = (
        _div((gy + _div(gm - 8, 6) + 100100) * 1461, 4)
        + _div(153 * _mod(gm + 9, 12) + 2, 5)
        + gd
        - 34840408
    )
    return d - _div(_div(gy + 100100 + _div(gm - 8, 6), 100) * 3, 4) + 752


def _d2g(jdn: int) -> tuple[int, int, int]:
    j = 4 * jdn + 139361631
    j += _div(_div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908
    i = _div(_mod(j, 1461), 4) * 5 + 308
    gd = _div(_mod(i, 153), 5) + 1
    gm = _mod(_div(i, 153), 12) + 1
    gy = _div(j, 1461) - 100100 + _div(8 - gm, 6)
    return gy, gm, gd


def _j2d(jy: int, jm: int, jd: int) -> int:
    _, gy, march = _jal_cal(jy)
    return _g2d(gy, 3, march) + (jm - 1) * 31 - _div(jm, 7) * (jm - 7) + jd - 1


def _d2j(jdn: int) -> tuple[int, int, int]:
    gy, _, _ = _d2g(jdn)
    jy = gy - 621
    leap, _, march = _jal_cal(jy)
    jdn1f = _g2d(gy, 3, march)
    k = jdn - jdn1f

    if k >= 0:
        if k <= 185:
            return jy, 1 + _div(k, 31), _mod(k, 31) + 1
        k -= 186
    else:
        jy -= 1
        k += 179
        if leap == 1:
            k += 1

    return jy, 7 + _div(k, 30), _mod(k, 30) + 1


def jalali_month_length(jy: int, jm: int) -> int:
    """Return number of days in Jalali year/month."""
    if jm <= 6:
        return 31
    if jm <= 11:
        return 30
    leap, _, _ = _jal_cal(jy)
    return 30 if leap == 0 else 29


def gregorian_to_jalali(g_date: date) -> tuple[int, int, int]:
    """Convert a Gregorian date into (year, month, day) in the Jalali calendar."""
    return _d2j(_g2d(g_date.year, g_date.month, g_date.day))


def jalali_to_gregorian(jy: int, jm: int, jd: int) -> date:
    """Convert a Jalali date into Gregorian date."""
    safe_day = min(jd, jalali_month_length(jy, jm))
    gy, gm, gd = _d2g(_j2d(jy, jm, safe_day))
    return date(gy, gm, gd)


def to_tehran_date(dt: datetime) -> date:
    """Normalize a datetime (naive interpreted as UTC) to Asia/Tehran local date."""
    aware = dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt
    return aware.astimezone(TEHRAN_TZ).date()


def _utc_bounds(start_local: date, end_local: date) -> tuple[datetime, datetime]:
    start_utc = datetime.combine(start_local, time.min, tzinfo=TEHRAN_TZ).astimezone(timezone.utc)
    end_utc = datetime.combine(end_local, time(23, 59, 59, 999000), tzinfo=TEHRAN_TZ).astimezone(
        timezone.utc
    )
    return start_utc, end_utc


def get_jalali_period(occurred_at: datetime, granularity: str = "month") -> JalaliPeriod:
    """Compute month or Saturday-to-Friday week Jalali bucket metadata for an occurred_at timestamp."""
    local_d = to_tehran_date(occurred_at)

    if granularity == "week":
        # Saturday is the start of the Persian week (Python weekday: Mon=0 .. Sat=5, Sun=6).
        days_since_saturday = (local_d.weekday() + 2) % 7
        week_start = local_d - timedelta(days=days_since_saturday)
        week_end = week_start + timedelta(days=6)
        jy, jm, jd = gregorian_to_jalali(week_start)
        start_utc, end_utc = _utc_bounds(week_start, week_end)
        return JalaliPeriod(
            key=f"W:{jy:04d}-{jm:02d}-{jd:02d}",
            label=f"هفتهٔ {to_persian_digits(jd)} {PERSIAN_MONTHS[jm - 1]} {to_persian_digits(jy)}",
            sort_value=jy * 10000 + jm * 100 + jd,
            start_at=start_utc,
            end_at=end_utc,
        )

    jy, jm, _ = gregorian_to_jalali(local_d)
    month_start = jalali_to_gregorian(jy, jm, 1)
    month_end = jalali_to_gregorian(jy, jm, jalali_month_length(jy, jm))
    start_utc, end_utc = _utc_bounds(month_start, month_end)
    return JalaliPeriod(
        key=f"{jy:04d}-{jm:02d}",
        label=f"{PERSIAN_MONTHS[jm - 1]} {to_persian_digits(jy)}",
        sort_value=jy * 100 + jm,
        start_at=start_utc,
        end_at=end_utc,
    )
