import { useCallback, useEffect, useState } from "react";
import { ConstellationPreview } from "./components/ConstellationPreview";

interface HealthResponse {
  status: string;
  database: string;
  counts: {
    nodes: number;
    edges: number;
    dimensions: number;
    concepts: number;
  };
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const checkMemoryConnection = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/health");
      if (!res.ok) {
        throw new Error(`پاسخ سرور با کد ${res.status} برگشت.`);
      }
      const data = (await res.json()) as HealthResponse;
      setHealth(data);
    } catch (err: unknown) {
      setHealth(null);
      setError(
        err instanceof Error
          ? err.message
          : "ارتباط با سرویس حافظه برقرار نشد."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void checkMemoryConnection();
  }, [checkMemoryConnection]);

  const isReady = health?.status === "ok" && health.database === "connected";

  const renderMemorySummary = () => {
    if (loading) {
      return (
        <div className="memory-note">
          <p className="memory-note-text">در حال بیدار کردن حافظهٔ نوشته‌ها...</p>
        </div>
      );
    }

    if (error || !isReady) {
      return (
        <div className="error-panel" role="alert">
          <p className="error-title">ارتباط با حافظهٔ آرشیو برقرار نشد</p>
          <p className="error-copy">
            {error ?? "سرویس بک‌اند یا دیتابیس در دسترس نیست. پس از بررسی وضعیت سرور دوباره امتحان کنید."}
          </p>
          <button
            type="button"
            className="retry-btn"
            onClick={() => void checkMemoryConnection()}
          >
            بررسی دوباره
          </button>
        </div>
      );
    }

    const { nodes, edges, dimensions, concepts } = health.counts;

    if (nodes === 0) {
      return (
        <div className="memory-note">
          <p className="memory-note-text">
            آرشیو آمادهٔ شنیدن است؛ هنوز هیچ دل‌نوشته‌ای ثبت نشده.
          </p>
          <p className="memory-note-detail">
            {dimensions} بُعد اولیهٔ ارتباط آماده است تا با ورود اولین نوشته‌ها، خط‌های خام شکل بگیرند.
          </p>
        </div>
      );
    }

    return (
      <div className="memory-note">
        <p className="memory-note-text">
          {nodes} نوشته در حافظه است و {edges} پیوند میان آن‌ها جریان دارد.
        </p>
        <p className="memory-note-detail">
          {concepts} مفهوم نام‌گذاری‌شده در {dimensions} بُعد ارتباطی فعال است.
        </p>
      </div>
    );
  };

  return (
    <div className="page-shell">
      <header className="topbar">
        <div className="wordmark">
          <h1 className="wordmark-title">Ænima</h1>
          <span className="wordmark-epigraph">Where is my mind?</span>
        </div>

        <div className="presence" aria-live="polite">
          <span
            className={`presence-dot ${loading ? "" : isReady ? "is-ready" : "is-down"}`}
          />
          <span>
            {loading ? "در حال بررسی" : isReady ? "حافظه بیدار است" : "حافظه در دسترس نیست"}
          </span>
        </div>
      </header>

      <main className="sanctuary-grid">
        <section className="prose-column">
          <h2 className="lead-heading">
            جایی که دل‌نوشته‌ها فقط انبار نمی‌شوند، بلکه شکل می‌گیرند تا ببینیشان.
          </h2>
          <p className="lead-copy">
            در Ænima نوشته‌هایت بدون تکه‌تکه‌شدن و بدون برچسب‌های آماده می‌مانند. سیستم تنها
            نزدیکی‌های پنهان را با خط‌های خام نشان می‌دهد؛ نام‌گذاری، جنس پیوند و کشف معنا با
            خود توست.
          </p>

          <ul className="principles-list">
            <li className="principles-item">
              <span className="principles-mark" aria-hidden="true" />
              <span>هر نوشته یکپارچه می‌ماند تا لحن و جریان کلی‌اش گم نشود.</span>
            </li>
            <li className="principles-item">
              <span className="principles-mark" aria-hidden="true" />
              <span>سیستم فقط خط می‌کشد؛ جنس و نام هر پیوند را خودت می‌سازی.</span>
            </li>
            <li className="principles-item">
              <span className="principles-mark" aria-hidden="true" />
              <span>زمان وقوع از زمان ثبت جداست تا خاطرات قدیمی تصویر امروز را کج نکنند.</span>
            </li>
          </ul>

          {renderMemorySummary()}
        </section>

        <ConstellationPreview />
      </main>

      <footer className="page-footer">
        فاز ۱ بر پایهٔ هستهٔ متنی آماده است؛ در گام بعدی ثبت دل‌نوشته‌ها و گراف زنده به این فضا اضافه می‌شود.
      </footer>
    </div>
  );
}

export default App;
