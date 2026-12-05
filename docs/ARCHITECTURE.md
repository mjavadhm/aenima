# معماری فنی و طراحی دیتابیس — Ænima (فاز ۱)

این سند تصمیم‌های فنی، معماری استقرار و طراحی دیتابیس فاز ۱ پروژهٔ **Ænima** را بر اساس اصول [README.md](../README.md) مستند می‌کند.

---

## ۱. تصمیم‌های فنی و معماری استقرار (فاز ۱)

### استک انتخابی
- **بک‌اند:** Python 3.12 + FastAPI + Uvicorn (API-first با خروجی REST/JSON برای اتصال وب‌سایت و اپلیکیشن‌های آینده)
- **دیتابیس:** PostgreSQL 17 (ایجاد یک دیتابیس اختصاصی با نام `aenima` روی کانتینر Postgres موجود در سرور)
- **جستجوی متنی فارسی:** اکستنشن `pg_trgm` در PostgreSQL
- **جستجوی معنایی و کشف پیوندها:** تک‌کانال خالص با مدل‌های Embedding گوگل (Gemini API، روی پلن رایگان) + ذخیرهٔ بردارها در Postgres و محاسبهٔ شباهت کسینوسی در بک‌اند با `numpy`
- **فرانت‌اند:** React + TypeScript (Vite) به‌صورت Static Build سرو شده با Nginx (بدون نیاز به اجرای Node.js روی سرور)
- **استقرار روی سرور:** اجرای مستقیم بک‌اند با Python `venv` + `systemd` پشت Nginx (بدون داکر برای اپلیکیشن)
- **دسترسی و احراز هویت:** در قدم اول بدون سیستم لاگین (برای شروع سریع و تمرکز روی هستهٔ محصول)

### اصول فنی هم‌راستا با README
1. **یکپارچگی متن (Whole-Note Continuity):** کل متن هر دل‌نوشته یکپارچه ذخیره و یکپارچه Embed می‌شود؛ هیچ تکه‌تکه‌کردن خودکاری انجام نمی‌شود.
2. **کشف تک‌کانالهٔ بدون تفسیر AI:** برخلاف رویکرد بازنویسی یا تحلیل متنی توسط LLM (که سلیقه و کلیشه‌های مدل را وارد نوشته می‌کند)، متن خامِ دست‌نخورده مستقیم تبدیل به بردار می‌شود. تفکیک `حسی`، `موضوعی`، `جسمی` و `رفتاری` هنگام معنادهی و نام‌گذاری دستیِ کاربر روی یال‌ها شکل می‌گیرد.
3. **سیستم خط می‌کشد، انسان معنا می‌دهد:** خروجی هوش مصنوعی فقط یال‌های پیشنهادیِ بی‌نام (`suggested`) با نمرهٔ شباهت است. نام‌گذاری، انتخاب بُعد و تأیید یا رد یال‌ها کاملاً در اختیار کاربر است.
4. **پرهیز از پیچیدگی زودهنگام:** در فاز ۱ فقط نودهای متنی (`note`) فعال هستند، اما ساختار دیتابیس از روز اول آمادهٔ افزودن نودهای فازهای بعدی (`movie`، `music`، `memory`، `body` و...) است.

---

## ۲. موجودیت‌های دیتابیس (PostgreSQL Schema)

دیتابیس فاز ۱ شامل **۵ جدول** است:

```text
nodes ──< node_embeddings
  │
  ├──< edges (source_id)
  └──< edges (target_id)
         ├──> dimensions (dimension_id)
         └──> concepts   (concept_id)
                └──> dimensions (dimension_id)
```

### ۱. `nodes` (گره‌ها — ورودی‌های سیستم)
هستهٔ تمام ورودی‌ها. در فاز ۱ همهٔ رکوردها `type = 'note'` هستند:
- **`id` (`UUID`, PK):** شناسهٔ یکتا
- **`type` (`VARCHAR(50)`, NOT NULL, default `'note'`):** نوع نود (آماده برای گسترش در فازهای بعد)
- **`title` (`TEXT`, nullable):** عنوان اختیاری
- **`content` (`TEXT`, NOT NULL):** متن کامل و دست‌نخوردهٔ دل‌نوشته
- **`occurred_at` (`TIMESTAMPTZ`, NOT NULL, default `NOW()`):** زمان واقعی وقوع تجربه/خاطره (جدا از زمان ثبت)
- **`occurred_precision` (`VARCHAR(16)`, default `'exact'`):** دقت زمان وقوع (`exact` | `day` | `month` | `year`) برای خاطرات قدیمی با تاریخ تقریبی
- **`impact` (`SMALLINT`, nullable, `1..5`):** میزان اثرگذاری یا درگیری ذهنی
- **`is_exception` (`BOOLEAN`, default `FALSE`):** نشانگر لحظه‌های استثنا (مواقعی که برخلاف الگوی همیشگی، حال یا واکنش تغییر کرده است)
- **`metadata` (`JSONB`, default `'{}'`):** فیلد منعطف برای جزئیات اختصاصیِ انواع نودهای آینده
- **`created_at` / `updated_at` (`TIMESTAMPTZ`):** زمان ثبت و آخرین ویرایش

### ۲. `node_embeddings` (بردارهای معنایی)
نگهداری بردارها در جدول مجزا به همراه نام مدل و شمارهٔ چانک:
- **`id` (`BIGSERIAL`, PK)**
- **`node_id` (`UUID`, FK → `nodes.id`, ON DELETE CASCADE)**
- **`model` (`VARCHAR(100)`, NOT NULL):** نام دقیق مدل Embedding (مثلاً `gemini-embedding-001`)
- **`chunk_index` (`INTEGER`, NOT NULL, default `0`):** اندیس بخشِ متن برای نوشته‌هایی که از سقف پنجرهٔ مدل طولانی‌تر باشند
- **`dimensions` (`INTEGER`, NOT NULL):** طول بردار
- **`vector` (`REAL[]`, NOT NULL):** آرایهٔ بردار در Postgres استاندارد (بدون وابستگی به اکستنشن اضافه)
- **`created_at` (`TIMESTAMPTZ`)**
- قید یکتایی روی `(node_id, model, chunk_index)` تا هم تغییر مدل بدون تداخل انجام شود و هم یک نوشتهٔ طولانی بتواند چند بردار داشته باشد (بدون تبدیل شدن به چند گره یا چند یال تکراری در گراف).

### ۳. `dimensions` (جنس / بُعد ارتباط)
ابعاد کاملاً داینامیک و قابل تعریف/ویرایش توسط کاربر:
- **`id` (`SERIAL`, PK)**
- **`name` (`VARCHAR(100)`, UNIQUE, NOT NULL):** مثل `حسی`، `موضوعی`، `جسمی`، `رفتاری`، `زمانی`
- **`color` (`VARCHAR(16)`, default `'#64748B'`):** رنگ نمایش یال‌ها در گراف و فیلترها
- **`description` (`TEXT`, nullable):** توضیح اختیاری
- **`sort_order` (`INTEGER`, default `0`):** ترتیب نمایش در رابط کاربری
- **`created_at` (`TIMESTAMPTZ`)**

### ۴. `concepts` (مفاهیم و الگوهای کشف‌شده)
نام‌هایی که کاربر به پیوندها می‌دهد (مثلاً «فشار مقایسه»، «فرار با گوشی»):
- **`id` (`UUID`, PK)**
- **`name` (`VARCHAR(150)`, UNIQUE, NOT NULL):** نام شخصی مفهوم
- **`dimension_id` (`INTEGER`, FK → `dimensions.id`, ON DELETE SET NULL):** بُعد پیش‌فرض این مفهوم
- **`description` (`TEXT`, nullable):** یادداشت کاربر دربارهٔ این مفهوم
- **`created_at` / `updated_at` (`TIMESTAMPTZ`)**

**چرا جدول مجزا به جای متن آزاد روی یال؟**
- جلوگیری از دوگانگی املایی هنگام نام‌گذاری‌های بعدی
- امکان **تغییر نام (Rename)**، **ادغام (Merge)** و **تفکیک (Split)** مفاهیم در طول زمان
- محاسبهٔ دقیق و سریع روند زمانی مفاهیم در داشبورد مانیتورینگ

### ۵. `edges` (یال‌ها — پیوندهای بین گره‌ها)
- **`id` (`UUID`, PK)**
- **`source_id` (`UUID`, FK → `nodes.id`, ON DELETE CASCADE)**
- **`target_id` (`UUID`, FK → `nodes.id`, ON DELETE CASCADE)**
- **`origin` (`VARCHAR(20)`, NOT NULL):** `'ai_suggested'` (پیشنهاد سیستم) یا `'manual'` (ایجادشده توسط کاربر)
- **`status` (`VARCHAR(20)`, NOT NULL):** `'suggested'` (خام و بی‌نام) | `'accepted'` (تأیید و نام‌گذاری‌شده) | `'rejected'` (ردشده)
- **`similarity` (`REAL`, nullable, `0.0..1.0`):** نمرهٔ شباهت برداری برای پیشنهادهای سیستم
- **`dimension_id` (`INTEGER`, FK → `dimensions.id`, ON DELETE SET NULL):** جنس ارتباط
- **`concept_id` (`UUID`, FK → `concepts.id`, ON DELETE SET NULL):** مفهوم نسبت‌داده‌شده
- **`note` (`TEXT`, nullable):** یادداشت اختصاصی روی این پیوند
- **`intensity` (`SMALLINT`, nullable, `1..5`):** شدت ارتباط
- **`created_at` / `updated_at` (`TIMESTAMPTZ`)**

**قواعد کلیدی روی `edges`:**
1. یک جفت نود (`A` و `B`) می‌تواند هم‌زمان **چندین یال تأییدشده (`accepted`)** داشته باشد (مثلاً یک پیوند `موضوعی` و یک پیوند `حسی` به صورت هم‌زمان).
2. با یک Partial Unique Index روی `(LEAST(source_id, target_id), GREATEST(source_id, target_id)) WHERE origin = 'ai_suggested'` تضمین می‌شود سیستم برای هر جفت نود حداکثر یک پیشنهاد AI بسازد و اگر کاربر آن را `rejected` یا `accepted` کرد، دوباره پیشنهاد تکراری تولید نشود.
3. کاربر هر زمان بخواهد می‌تواند از طریق `origin = 'manual'` خط‌های جدید و اضافی بین هر جفت نود رسم کند.

---

## ۳. اسکیمای SQL مرجع (PostgreSQL 17)

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE nodes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type VARCHAR(50) NOT NULL DEFAULT 'note',
    title TEXT,
    content TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    occurred_precision VARCHAR(16) NOT NULL DEFAULT 'exact'
        CHECK (occurred_precision IN ('exact', 'day', 'month', 'year')),
    impact SMALLINT CHECK (impact BETWEEN 1 AND 5),
    is_exception BOOLEAN NOT NULL DEFAULT FALSE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_nodes_type ON nodes (type);
CREATE INDEX idx_nodes_occurred_at ON nodes (occurred_at DESC);
CREATE INDEX idx_nodes_content_trgm ON nodes USING GIN (content gin_trgm_ops);

CREATE TABLE node_embeddings (
    id BIGSERIAL PRIMARY KEY,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    model VARCHAR(100) NOT NULL,
    kind VARCHAR(24) NOT NULL DEFAULT 'whole' CHECK (kind IN ('whole', 'llm_chunk')),
    chunk_index INTEGER NOT NULL DEFAULT 0 CHECK (chunk_index >= 0),
    start_line INTEGER,
    end_line INTEGER,
    chunk_text TEXT,
    dimensions INTEGER NOT NULL CHECK (dimensions > 0),
    vector REAL[] NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_node_embeddings_node_model_kind_chunk UNIQUE (node_id, model, kind, chunk_index)
);

CREATE INDEX idx_node_embeddings_model ON node_embeddings (model);
CREATE INDEX idx_node_embeddings_model_kind ON node_embeddings (model, kind);

CREATE TABLE dimensions (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    color VARCHAR(16) NOT NULL DEFAULT '#64748B',
    description TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE concepts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(150) NOT NULL UNIQUE,
    dimension_id INTEGER REFERENCES dimensions(id) ON DELETE SET NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_concepts_name_trgm ON concepts USING GIN (name gin_trgm_ops);

CREATE TABLE edges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    target_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    origin VARCHAR(20) NOT NULL CHECK (origin IN ('ai_suggested', 'manual')),
    status VARCHAR(20) NOT NULL CHECK (status IN ('suggested', 'accepted', 'rejected')),
    discovery_mode VARCHAR(24) CHECK (discovery_mode IN ('whole', 'whole_on_axes', 'chunk_on_axes') OR discovery_mode IS NULL),
    axis_key VARCHAR(64),
    evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    similarity REAL CHECK (similarity >= 0.0 AND similarity <= 1.0),
    dimension_id INTEGER REFERENCES dimensions(id) ON DELETE SET NULL,
    concept_id UUID REFERENCES concepts(id) ON DELETE SET NULL,
    note TEXT,
    intensity SMALLINT CHECK (intensity BETWEEN 1 AND 5),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (source_id <> target_id)
);

CREATE UNIQUE INDEX uq_edges_ai_pair_mode_axis
    ON edges (
        LEAST(source_id, target_id),
        GREATEST(source_id, target_id),
        COALESCE(discovery_mode, ''),
        COALESCE(axis_key, '')
    )
    WHERE origin = 'ai_suggested';

CREATE INDEX idx_edges_source ON edges (source_id);
CREATE INDEX idx_edges_target ON edges (target_id);
CREATE INDEX idx_edges_status ON edges (status);
CREATE INDEX idx_edges_dimension ON edges (dimension_id);
CREATE INDEX idx_edges_concept ON edges (concept_id);
CREATE INDEX idx_edges_discovery_mode ON edges (discovery_mode);

-- ابعاد پیشنهادی اولیه (کاملاً قابل ویرایش یا حذف توسط کاربر)
INSERT INTO dimensions (name, color, sort_order) VALUES
    ('حسی', '#EC4899', 1),
    ('موضوعی', '#3B82F6', 2),
    ('جسمی', '#10B981', 3),
    ('رفتاری', '#F59E0B', 4),
    ('زمانی', '#8B5CF6', 5);
```

---

## ۴. فلوهای عملیاتی و فنی سیستم (System Workflows)

### الف) فلوی ثبت دل‌نوشته و کشف خط‌های پیشنهادی (`Create Note`)
1. **ذخیرهٔ فوری و امن متن:** کاربر متن کامل (`content`)، زمان وقوع (`occurred_at` و `occurred_precision`) و فیلدهای اختیاری (`title`، `impact`، `is_exception`) را به `POST /api/notes` می‌فرستد. بک‌اند بلافاصله رکورد را در `nodes` ذخیره می‌کند و پاسخ می‌دهد؛ بنابراین کندی یا قطعی موقت API گوگل هرگز باعث از دست رفتن نوشته نمی‌شود.
2. **ساخت بردار در پس‌زمینه (Background Task):** کل متن یکپارچه برای مدل Embedding گوگل ارسال و بردار در `node_embeddings` ذخیره می‌شود.
   - **مدیریت متن‌های طولانی‌تر از پنجرهٔ مدل (`8192` توکن در `gemini-embedding-2`):** متن اصلی همیشه یکپارچه در `nodes` می‌ماند؛ اما اگر هنگام ساخت بردار حجم متن از پنجرهٔ مدل بیشتر شود، تا **آخرین سرخط/پاراگراف (`\n`) پیش از پر شدن پنجره** شکسته می‌شود و هر بخش با `chunk_index` مستقل در `node_embeddings` ذخیره می‌گردد.
   - اگر درخواست به گوگل خطا خورد (مثلاً Rate Limit یا Timeout)، نود بدون ردیفِ بردار در `node_embeddings` باقی می‌ماند و کاربر می‌تواند بعداً با مکانیزم Retry (یا کار زمان‌بندی‌شده) بردارهای جاافتاده را کامل کند.
   - > **نکته برای بهبود آینده (TODO):** تقسیمِ متونِ طولانی روی آخرین سرخط پیش از سقف پنجره یک راه‌حل سادهٔ اولیه است تا از شکستن ناگهانی وسط پاراگراف جلوگیری شود. در گام‌های بعدی باید روش دقیق‌تری (مثل هم‌پوشانی معنایی بین چانک‌ها یا تجمیع بهتر بردارهای چندبخشی) جایگزین یا بهینه‌سازی شود.
3. **کشف یال‌های خام در ۳ حالت (`suggested`):** بلافاصله پس از ذخیرهٔ بردار کل (`kind = 'whole'`) و چانک‌های استخراج‌شده توسط `gemini-3.5-flash-lite` بدون تغییر متن (`kind = 'llm_chunk'`)، سه حالت کشف اجرا می‌شود:
   - **`whole` (کل به کل):** شباهت کسینوسی بین بردارهای کلِ نوشته‌ها.
   - **`whole_on_axes` (کل نود × محور):** چانک‌های LLM محورهای یکتاسازی‌شده (آستانهٔ ادغام `0.78`) را می‌سازند و بردار کل هر نوشته با محورها سنجیده می‌شود.
   - **`chunk_on_axes` (چانک × محور):** چانک‌های نوشته‌ها با محورهای یکتاسازی‌شده مقایسه می‌شوند و امکان کشف چندین یال مجزا بین دو نود را همراه با شواهد دقیقِ `evidence` فراهم می‌کنند.
4. **ذخیره با آستانهٔ پایه:** یال‌های `suggested` هر حالت از کفِ پایه ذخیره می‌شوند تا جابه‌جایی اسلایدر حساسیت و تغییر حالت کشف در رابط کاربری کاملاً آنی باشد. یال‌های `accepted` و `manual` همیشه مستقل از حالت کشف در گراف باقی می‌مانند.

### ب) فلوی گراف، فیلترها و معنادهی (`Graph & Edge Review`)
1. **واکشی گراف (`GET /api/graph`):** فرانت‌اند با پارامترهای فیلتر درخواست می‌زند:
   - `min_similarity`: آستانهٔ اسلایدر حساسیت (فقط یال‌های `suggested` بالاتر از این عدد برمی‌گردند؛ یال‌های `accepted` همیشه مستقل از اسلایدر نمایش داده می‌شوند)
   - `status`: فیلتر وضعیت (`suggested`، `accepted` یا هر دو؛ `rejected` هرگز به گراف نمی‌آید)
   - `dimension_ids` و `concept_ids`: فیلتر بر اساس جنس ارتباط یا مفهوم خاص (برای لنزها و فیلتر تقاطعی)
   - `from_occurred` و `to_occurred`: فیلتر بازهٔ زمانی بر اساس `occurred_at`
   - `focus_node_id` و `depth`: حالت تمرکز (Focus Mode) برای نمایش یک گره و همسایه‌های درجه ۱ یا ۲ آن
2. **بررسی و تصمیم‌گیری روی خط خام (`suggested`):** کاربر روی خط کلیک می‌کند و دو نوشتهٔ دو طرف خط کنار هم باز می‌شوند:
   - **تأیید و نام‌گذاری (`PATCH /api/edges/{id}`):** کاربر `dimension_id`، `concept_id` (یا نام مفهوم جدید که در جا ساخته می‌شود)، `intensity` و `note` را ثبت می‌کند و وضعیت یال به `accepted` تغییر می‌کند.
   - **رد کردن:** وضعیت یال به `rejected` تغییر می‌کند؛ خط مخفی می‌شود و سیستم به لطف قید `uq_edges_ai_pair` دیگر این جفت را پیشنهاد نمی‌دهد.
   - **نگه داشتن برای بعد:** وضعیت `suggested` باقی می‌ماند.
3. **رسم خط دستی (`POST /api/edges` با `origin = 'manual'`):** کاربر می‌تواند مستقیماً بین دو نود خط بکشد — حتی اگر بین همان دو نود قبلاً یک خط با بُعد دیگر ثبت شده باشد.

### ج) فلوی ویرایش نوشته و تکامل مفاهیم (`Edit & Evolve`)
1. **ویرایش متن نود (`PATCH /api/notes/{id}`):**
   - اگر فقط متادیتا (`occurred_at`، `impact`، `is_exception`، `title`) عوض شود، نیازی به بازساخت بردار نیست.
   - اگر `content` تغییر کند، بردار جدید ساخته و در `node_embeddings` جایگزین می‌شود و فقط یال‌های `suggested` متصل به آن نود بازمحاسبه می‌شوند. **یال‌های `accepted` و `rejected` که تصمیم کاربر روی آن‌ها ثبت شده دست‌نخورده می‌مانند.**
2. **تکامل مفاهیم (`Concepts`):**
   - **تغییر نام (Rename):** ویرایش `name` در جدول `concepts` به‌صورت یکجا در کل گراف دیده می‌شود.
   - **ادغام (Merge):** تمام یال‌های متصل به `source_concept_id` در یک تراکنش به `target_concept_id` منتقل شده و مفهوم مبدأ حذف می‌شود.
   - **تفکیک (Split):** کاربر زیرمجموعه‌ای از یال‌های یک مفهوم کلی را انتخاب می‌کند تا به یک مفهوم جدید منتقل شوند.

### د) فلوی جستجو و کشف نقاط استثنا (`Search & Exceptions`)
1. **جستجوی ترکیبی (`GET /api/search`):**
   - **حالت عینی/کلمه‌ای:** جستجو با `pg_trgm` روی `nodes.content`، `nodes.title` و `concepts.name`
   - **حالت معنایی:** متن پرس‌وجوی کاربر به‌صورت موقت (بدون ذخیره در دیتابیس) با مدل Gemini Embed شده و نزدیک‌ترین نودها به ترتیب شباهت کسینوسی برگردانده می‌شوند.
2. **کشف نقاط استثنا:** امکان فیلتر کردن `is_exception = true` در سرچ، گراف و تایم‌لاین؛ همچنین هنگام بررسی یک `concept` مشخص، نمایش نودهای استثنای مرتبط با آن الگو تا کاربر ببیند در روزهای خروج از الگو چه تفاوتی وجود داشته است.

### هـ) فلوی زمان و مانیتورینگ (`Timeline & Dashboard`)
- تمام نمودارهای روند و بازه‌های زمانی منحصراً بر پایهٔ **`occurred_at`** محاسبه می‌شوند تا ثبتِ خاطرات قدیمی آمار زمان حال را منحرف نکند.
- داشبورد آمارهای زیر را برمی‌گرداند:
  - تعداد نوشته‌ها در بازهٔ زمانی (ماهانه/هفتگی)
  - سهم و روند تکرار هر `concept` و `dimension` روی یال‌های `accepted`
  - شمارش و لیست لحظه‌های `is_exception` در کنار روند مفاهیم

---

## ۵. قرارداد اولیهٔ API (Phase 1 REST Endpoints)

| گروه | متد و مسیر | کاربرد |
| :--- | :--- | :--- |
| **یادداشت‌ها (`Notes`)** | `POST /api/notes` | ثبت دل‌نوشته و شروع ساخت Embedding در پس‌زمینه |
| | `GET /api/notes` | لیست یادداشت‌ها با فیلتر زمانی، `is_exception` و وضعیت بردار |
| | `GET /api/notes/{id}` | جزئیات کامل یک یادداشت به همراه یال‌های متصل |
| | `PATCH /api/notes/{id}` | ویرایش متن یا متادیتا (و بازساخت بردار در صورت تغییر متن) |
| | `DELETE /api/notes/{id}` | حذف یادداشت و یال‌ها/بردارهای وابسته |
| **گراف و یال‌ها (`Graph & Edges`)** | `GET /api/graph` | دریافت نودها و یال‌ها بر اساس حساسیت، ابعاد، مفاهیم، زمان و Focus Mode |
| | `POST /api/edges` | ایجاد یال دستی (`manual`) بین دو نود |
| | `PATCH /api/edges/{id}` | تأیید/نام‌گذاری (`accepted`)، ویرایش یا رد (`rejected`) یک یال |
| | `DELETE /api/edges/{id}` | حذف یک یال |
| **ابعاد و مفاهیم (`Dimensions & Concepts`)** | `GET / POST / PATCH / DELETE /api/dimensions` | مدیریت ابعاد ارتباط (`حسی`، `موضوعی` و...) |
| | `GET / POST / PATCH / DELETE /api/concepts` | لیست و مدیریت مفاهیم |
| | `POST /api/concepts/merge` | ادغام دو مفهوم در یک تراکنش |
| | `POST /api/concepts/split` | تفکیک تعدادی از یال‌ها به یک مفهوم جدید |
| **جستجو و داشبورد** | `GET /api/search` | جستجوی متنی (`pg_trgm`) و معنایی (Embedding موقت پرس‌وجو) |
| | `GET /api/dashboard/timeline` | روند زمانی مفاهیم، ابعاد و نقاط استثنا بر اساس `occurred_at` |
| **سیستم** | `GET /api/health` | بررسی سلامت سرویس و اتصال دیتابیس |
| | `POST /api/system/sync-embeddings` | تولید بردار برای یادداشت‌هایی که هنوز بردار مدل فعال را ندارند |

---

## ۶. ملاحظات تاب‌آوری و مقیاس (Resilience Notes)
- **تاب‌آوری در برابر خطای API گوگل:** چون `nodes` و `node_embeddings` از هم جدا هستند، نبودِ موقت بردار سیستم را قفل نمی‌کند و `sync-embeddings` به‌صورت ایمن بردارهای جاافتاده را تکمیل می‌کند.
- **مقیاس و کارایی روی سرور فعلی:** در فاز ۱ برای چند هزار دل‌نوشته، نگهداری بردارها در `REAL[]` و محاسبهٔ شباهت با `numpy` کمتر از چند ده مگابایت رم و چند میلی‌ثانیه زمان می‌برد و هیچ نیازی به سرویس‌های سنگین جستجوی برداری ندارد.
- **آمادگی برای فاز ۲:** تمام اندپوینت‌ها و مدل داده از ابتدا برای اضافه شدن انواع جدید نود (`movie`، `music`، `memory`، `body` و...) از طریق فیلد `type` و `metadata` آماده طراحی شده‌اند.

---

## ۷. نقشهٔ پیاده‌سازی گام‌به‌گام (Vertical Slices)

توسعهٔ بک‌اند و فرانت‌اند به‌صورت هم‌زمان و در قالب برش‌های عمودی انجام می‌شود تا در پایان هر گام یک نسخهٔ قابل اجرا و لمس وجود داشته باشد:

- **برش ۰ — اتصال کامل (زیرساخت و اسکلت):** ساخت دیتابیس `aenima` در Postgres سرور، راه‌اندازی ساختار FastAPI + Alembic (مایگریشن ۵ جدول) با `/api/health`، و راه‌اندازی اسکلت React + TypeScript (Vite) با چیدمان RTL فارسی متصل به بک‌اند.
- **برش ۱ — نوشتن + کشف خط‌ها + گراف اولیه:** پیاده‌سازی ثبت و لیست دل‌نوشته‌ها (`occurred_at` و `is_exception`)، ساخت Embedding گوگل در پس‌زمینه، محاسبهٔ شباهت و `GET /api/graph` اولیه؛ همراه با فرم ثبت و گراف `Cytoscape.js` با اسلایدر حساسیت در فرانت‌اند.
- **برش ۲ — کلیک روی خط، معنادهی و خط دستی:** پیاده‌سازی تأیید/رد یال‌ها، رسم خط دستی و CRUD `dimensions` و `concepts`؛ همراه با سایدبار مقایسهٔ دو نوشته کنار هم، انتخاب/ساخت بُعد و مفهوم، و رنگ‌آمیزی یال‌ها.
- **برش ۳ — ویرایش، لنزها و Focus Mode:** پیاده‌سازی ویرایش/حذف امن نود (بدون تغییر روی یال‌های تصمیم‌گیری‌شده)، فیلترهای تقاطعی گراف و Focus Mode در بک‌اند و فرانت‌اند.
- **برش ۴ — جستجو، تکامل مفاهیم و تایم‌لاین:** پیاده‌سازی جستجوی عینی (`pg_trgm`) و معنایی، مدیریت `Rename / Merge / Split` مفاهیم، فیلتر نقاط استثنا، و داشبورد روند زمانی بر اساس `occurred_at`.
- **برش ۵ — استقرار نهایی روی سرور:** راه‌اندازی سرویس `systemd` برای بک‌اند، بیلد استاتیک فرانت روی Nginx، و تنظیم بکاپ‌گیری خودکار روزانه از دیتابیس.


