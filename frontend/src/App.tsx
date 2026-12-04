import { useEffect, useState } from "react";

interface HealthResponse {
  status: string;
  service: string;
  env: string;
  database: string;
  embedding_model: string;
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

  useEffect(() => {
    let active = true;

    fetch("/api/health")
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return (await res.json()) as HealthResponse;
      })
      .then((data) => {
        if (active) {
          setHealth(data);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : "خطا در اتصال به سرور");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const isConnected = health?.status === "ok" && health.database === "connected";

  return (
    <main className="container">
      <section className="card">
        <div className="header">
          <div>
            <h1 className="brand">Ænima</h1>
            <p className="subtitle">برش ۰ — اسکلت سیستم و اتصال زندهٔ فرانت، بک‌اند و دیتابیس</p>
          </div>
          <span className="badge">
            <span className={`dot ${loading ? "" : isConnected ? "ok" : "err"}`} />
            {loading ? "در حال بررسی..." : isConnected ? "متصل و آماده" : "قطع"}
          </span>
        </div>

        {error && <div className="error-box">خطا در دریافت وضعیت: {error}</div>}

        {health && (
          <>
            <div className="grid">
              <div className="stat">
                <div className="stat-label">گره‌ها (Nodes)</div>
                <div className="stat-value">{health.counts.nodes}</div>
              </div>
              <div className="stat">
                <div className="stat-label">یال‌ها (Edges)</div>
                <div className="stat-value">{health.counts.edges}</div>
              </div>
              <div className="stat">
                <div className="stat-label">ابعاد اولیه (Dimensions)</div>
                <div className="stat-value">{health.counts.dimensions}</div>
              </div>
              <div className="stat">
                <div className="stat-label">مفاهیم (Concepts)</div>
                <div className="stat-value">{health.counts.concepts}</div>
              </div>
            </div>

            <div className="meta">
              <span>
                دیتابیس: <code>{health.database}</code>
              </span>
              <span>
                مدل بردار: <code>{health.embedding_model}</code>
              </span>
              <span>
                محیط: <code>{health.env}</code>
              </span>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

export default App;
