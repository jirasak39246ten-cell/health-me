import fs from 'node:fs';

const MODEL_CANDIDATES = ['gemini-3.5-flash-lite', 'gemini-3-flash-preview'];
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_TEXT_LENGTH = 500;
const MAX_IMAGE_BASE64_LENGTH = 2_200_000; // ~1.6 MB binary

// Lightweight per-IP rate limit (20 requests / 60s per warm serverless instance)
const ipHits = new Map();
function isRateLimited(ip) {
  const now = Date.now();
  const windowMs = 60_000;
  const recent = (ipHits.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= 20) {
    ipHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  return false;
}

let cachedThaiDb = null;
function loadThaiFoodDb() {
  if (cachedThaiDb) return cachedThaiDb;
  try {
    const raw = fs.readFileSync(new URL('./thai-foods-db.json', import.meta.url), 'utf8');
    cachedThaiDb = JSON.parse(raw);
  } catch {
    cachedThaiDb = [];
  }
  return cachedThaiDb;
}

function findRelevantThaiFoods(text, db, limit = 16) {
  if (!text || !Array.isArray(db) || db.length === 0) return [];
  const cleanText = String(text)
    .toLowerCase()
    .replace(/7-11/g, '')
    .replace(/[0-9.,/+-]+/g, ' ')
    .trim();
  if (!cleanText) return [];

  const tokens = cleanText.split(/\s+/).filter((t) => t.length >= 2);
  const scored = [];

  for (const item of db) {
    const name = String(item.n || '').toLowerCase();
    const baseName = name.replace(/\([^)]*\)/g, '').trim();
    if (!baseName) continue;

    let score = 0;
    if (cleanText.includes(baseName)) {
      score += baseName.length * 4;
    } else if (baseName.includes(cleanText) && cleanText.length >= 2) {
      score += cleanText.length * 3;
    }

    for (const tok of tokens) {
      if (baseName.includes(tok)) {
        score += tok.length * 2;
      } else if (tok.length >= 4) {
        for (let i = 0; i <= tok.length - 3; i += 2) {
          const chunk = tok.slice(i, i + 3);
          if (baseName.includes(chunk)) score += 1.5;
        }
      }
    }

    if (score >= 4) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}

function extractQty(name) {
  if (!name) return 1;
  const cleaned = String(name).replace(/7-11/g, '');
  const unitMatch = cleaned.match(
    /(\d+(?:\.\d+)?)\s*(?:ลูก|ฟอง|จาน|ชาม|ถ้วย|ขวด|กล่อง|ชิ้น|ไม้|คำ|ทัพพี|ช้อน|ซอง|แก้ว|กระป๋อง|อัน|แผ่น|แท่ง|x|×)/i
  );
  if (unitMatch) return Number(unitMatch[1]) || 1;
  const anyNum = cleaned.match(/(?:^|\s)(\d+(?:\.\d+)?)(?:\s|$)/);
  if (anyNum) return Number(anyNum[1]) || 1;
  return 1;
}

function clampNum(val, min, max, decimals = 0) {
  const n = Number(String(val ?? '').replace(/,/g, ''));
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.min(max, Math.max(min, n));
  return decimals > 0 ? Number(clamped.toFixed(decimals)) : Math.round(clamped);
}

function sanitizeAndScaleItems(rawItems, myFoods) {
  if (!Array.isArray(rawItems)) return [];
  const validMyFoods = Array.isArray(myFoods) ? myFoods : [];

  return rawItems
    .filter((item) => item && typeof item === 'object' && String(item.food_name || '').trim())
    .slice(0, 25)
    .map((item) => {
      const name = String(item.food_name).trim().slice(0, 120);
      let calories = clampNum(item.calories, 0, 5000, 0);
      let protein_g = clampNum(item.protein_g, 0, 300, 1);
      let carbs_g = clampNum(item.carbs_g, 0, 600, 1);
      let fat_g = clampNum(item.fat_g, 0, 300, 1);

      // Guard: if AI matched a my_foods item with qty > 1 but returned 1-unit calories
      const qty = extractQty(name);
      if (qty > 1 && validMyFoods.length > 0) {
        const matched = validMyFoods.find((f) => {
          const fn = String(f?.food_name || '').trim().toLowerCase();
          return fn && name.toLowerCase().includes(fn);
        });
        if (matched && Number(matched.calories) > 0) {
          const singleCal = Number(matched.calories);
          if (Math.abs(calories - singleCal) <= Math.max(15, singleCal * 0.12)) {
            calories = clampNum(singleCal * qty, 0, 5000, 0);
            protein_g = clampNum(Number(matched.protein_g || 0) * qty, 0, 300, 1);
            carbs_g = clampNum(Number(matched.carbs_g || 0) * qty, 0, 600, 1);
            fat_g = clampNum(Number(matched.fat_g || 0) * qty, 0, 300, 1);
          }
        }
      }

      return { food_name: name, calories, protein_g, carbs_g, fat_g };
    });
}

function classifyError(status, errText = '') {
  if (status === 429) {
    return /PerDay|DAILY|quota/i.test(errText) ? 'quota_daily' : 'rate_limited';
  }
  if (status === 503 || status >= 500) return 'overloaded';
  if (status === 404) return 'model_not_found';
  if (status === 400) return 'bad_request';
  if (status === 401 || status === 403) return 'auth';
  return 'overloaded';
}

function parseRangeMid(str) {
  const s = String(str ?? '').trim();
  const m = s.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
  if (m) return (Number(m[1]) + Number(m[2])) / 2;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function buildLocalFallbackItem(text, matchedRefs) {
  if (!Array.isArray(matchedRefs) || matchedRefs.length === 0) return null;
  const top = matchedRefs[0];
  const qty = extractQty(text);
  const baseQty = extractQty(top.n);
  const ratio = (qty || 1) / (baseQty || 1);
  const cal = Math.round(parseRangeMid(top.k) * ratio);
  if (cal <= 0) return null;
  return {
    food_name: text.trim().slice(0, 120),
    calories: clampNum(cal, 0, 5000, 0),
    protein_g: clampNum(parseRangeMid(top.p) * ratio, 0, 300, 1),
    carbs_g: clampNum(parseRangeMid(top.c) * ratio, 0, 600, 1),
    fat_g: clampNum(parseRangeMid(top.f) * ratio, 0, 300, 1)
  };
}

function safeParseAiJson(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function sanitizeCoachContext(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const n = (v, lo, hi) => {
    const x = Number(v);
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : null;
  };
  return {
    goal: ['lose', 'maintain', 'gain'].includes(raw.goal) ? raw.goal : null,
    mealType: ['breakfast', 'lunch', 'dinner', 'snack'].includes(raw.mealType) ? raw.mealType : null,
    targetKcal: n(raw.targetKcal, 800, 6000),
    kcalRemaining: n(raw.kcalRemaining, -5000, 10000),
    proteinLeft: n(raw.proteinLeft, 0, 500)
  };
}

function buildContextBlock(ctx) {
  if (!ctx) return '';
  return [
    '',
    'บริบทผู้ใช้ (ตัวเลขเท่านั้น):',
    JSON.stringify(ctx),
    'ใช้บริบทนี้เพื่อเลือกขนาดเสิร์ฟที่สมเหตุสมผลเมื่อข้อความกำกวมเท่านั้น (เช่น "ข้าวน้อย", "กินนิดเดียว")',
    'ห้ามปรับค่าโภชนาการให้ตรงกับเป้าหมายหรืองบแคลอรี่ ต้องประเมินตามอาหารจริงที่ผู้ใช้กิน'
  ].join('\n');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const clientIp =
    String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
      .split(',')[0]
      .trim();
  if (isRateLimited(clientIp)) {
    return res.status(429).json({ error: 'ส่งคำขอถี่เกินไป รอสักครู่แล้วลองใหม่ครับ' });
  }

  const {
    text = '',
    imageBase64 = '',
    mimeType = 'image/jpeg',
    myFoods = [],
    context: rawCoachCtx = null
  } = req.body || {};
  const coachCtx = sanitizeCoachContext(rawCoachCtx);
  const trimmedText = typeof text === 'string' ? text.trim() : '';
  const hasImage = typeof imageBase64 === 'string' && imageBase64.length > 50;

  if (!trimmedText && !hasImage) {
    return res.status(400).json({ error: 'กรุณาระบุรายการอาหารหรือส่งรูปภาพ' });
  }

  if (trimmedText.length > MAX_TEXT_LENGTH) {
    return res.status(400).json({ error: 'ข้อความยาวเกินไป (สูงสุด 500 ตัวอักษร)' });
  }

  // Reject meaningless text without any Thai/Latin letters or digits when no image is attached
  if (!hasImage && !/[ก-๙a-zA-Z0-9]/.test(trimmedText)) {
    return res.status(400).json({ error: 'กรุณาพิมพ์ชื่ออาหารที่ชัดเจน' });
  }

  if (hasImage) {
    if (imageBase64.length > MAX_IMAGE_BASE64_LENGTH) {
      return res.status(413).json({ error: 'ไฟล์รูปภาพใหญ่เกินไป' });
    }
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return res.status(400).json({ error: 'รองรับเฉพาะไฟล์รูป JPEG, PNG หรือ WebP' });
    }
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error('[parse-food] Missing GEMINI_API_KEY');
    return res.status(503).json({ error: 'ระบบ AI ยังไม่พร้อมใช้งานชั่วคราว' });
  }

  const safeMyFoods = Array.isArray(myFoods) ? myFoods.slice(0, 60) : [];
  const myFoodsContext =
    safeMyFoods.length > 0
      ? `คลังอาหารประจำตัวผู้ใช้ (ให้ยึดค่าต่อ 1 หน่วยตามนี้เป็นหลักถ้าตรงกัน):\n${safeMyFoods
          .filter((f) => f && f.food_name)
          .map(
            (f) =>
              `- ${f.food_name}: ${f.calories} kcal, โปรตีน ${f.protein_g}g, คาร์บ ${f.carbs_g}g, ไขมัน ${f.fat_g}g (${f.serving_note || ''})`
          )
          .join('\n')}`
      : '';

  const thaiDb = loadThaiFoodDb();
  const matchedRefs = trimmedText ? findRelevantThaiFoods(trimmedText, thaiDb, 8) : [];
  const thaiRefContext =
    matchedRefs.length > 0
      ? `ฐานข้อมูลโภชนาการไทยอ้างอิง (ใช้ประกอบการประเมินแบบ case by case, คอลัมน์: ชื่อ | Kcal | โปรตีน | คาร์บ | ไขมัน):\n${matchedRefs
          .map((r) => `- ${r.n} [${r.cat}] | ${r.k} | ${r.p} | ${r.c} | ${r.f}`)
          .join('\n')}`
      : '';

  const imageInstructions = hasImage
    ? `
คำสั่งสำหรับรูปภาพที่แนบมา:
- ถ้ารูปเป็น "ฉลากข้อมูลโภชนาการ / หลังซอง 7-11": ให้อ่านชื่อสินค้าและตัวเลข พลังงานทั้งหมด (kcal), โปรตีน, คาร์โบไฮเดรต, ไขมัน ตามฉลากจริงอย่างแม่นยำ
- ถ้ารูปเป็น "จานอาหาร / เครื่องดื่ม": ระบุรายการอาหารทุกอย่างที่เห็น กะปริมาณตามจริง และคำนวณแคลอรีและสารอาหารให้แม่นยำ
`
    : '';

  const prompt = `
คุณคือนักโภชนาการผู้เชี่ยวชาญอาหารไทย อาหารตามสั่ง และสินค้าใน 7-11 (อ้างอิงฉลากโภชนาการไทยและกรมอนามัย)
หน้าที่: วิเคราะห์รายการอาหาร${hasImage ? 'จากรูปภาพและข้อความ' : 'จากข้อความ'} ออกเป็นรายการอาหารย่อยแต่ละรายการ พร้อมประเมินแคลอรีและสารอาหารให้ใกล้เคียงความเป็นจริงที่สุด

กฎสำคัญ:
1. ${myFoodsContext}
2. ${thaiRefContext}
3. ถ้าอาหารตรงกับคลังอาหารประจำตัวผู้ใช้ ให้ใช้ค่าต่อ 1 หน่วยจากคลังนั้นแล้วคูณตามจำนวนจริงเป๊ะๆ (เช่น กล้วยหอม 2 -> กล้วยหอม 2 ลูก = 210 kcal)
4. การตีความตัวเลขแบบย่อที่ผู้ใช้ไม่ได้พิมพ์หน่วย:
   - อาหารที่เป็นลูก/ชิ้น/ฟอง/ไม้ เช่น กล้วยหอม 2 = 2 ลูก, ขนมจีบไก่ 2 = 2 ลูก (ไม่ใช่ 2 กล่อง!), ไข่ต้ม 2 = 2 ฟอง, ลูกชิ้น 5 = 5 ลูก, หมูปิ้ง 3 = 3 ไม้
   - เนื้อสัตว์/ข้าว/ผัก ที่มีตัวเลขตั้งแต่ 30 ขึ้นไป เช่น อกไก่ 150 = 150 กรัม, ข้าวสวย 200 = 200 กรัม
   - ถ้าพิมพ์หลายอย่างติดกันในบรรทัดเดียว เช่น "กล้วยหอม 2 ขนมจีบไก่ 2" ต้องแยกออกมาเป็น 2 รายการใน items
   - ใส่หน่วยให้ชัดเจนใน food_name เสมอ
5. อาหารตามสั่งแบบผัด/ทอด บวกน้ำมันผัดตามจริง (~100-150 kcal) ยกเว้นระบุว่าคลีน/ไร้น้ำมัน/ต้ม/นึ่ง/ย่าง
6. ตรวจสอบความสอดคล้องของตัวเลข: calories ต้องใกล้เคียง (protein_g * 4) + (carbs_g * 4) + (fat_g * 9)
7. ถ้าผู้ใช้พิมพ์อธิบายยาวแบบภาษาพูด (เช่น "ลูกชิ้น 2 ไม้ ลูกชิ้นสีชมพูน่าจะเป็นนม 1 ไม้ รวมเป็น 3 ไม้") ให้เข้าใจบริบทรวม ไม่นับซ้ำ และแตกเป็นรายการอาหารจริงเสมอ — ตอบ {"items": []} เฉพาะกรณีที่ไม่มีอาหารอยู่ในข้อความเลยเท่านั้น
${imageInstructions}
8. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
{
  "items": [
    {
      "food_name": "ชื่ออาหารพร้อมจำนวนและหน่วย",
      "calories": 0,
      "protein_g": 0,
      "carbs_g": 0,
      "fat_g": 0
    }
  ]
}

${trimmedText ? `ข้อความจากผู้ใช้: "${trimmedText}"` : 'วิเคราะห์จากรูปภาพที่แนบมา'}
${buildContextBlock(coachCtx)}
`;

  const requestParts = [{ text: prompt }];
  if (hasImage) {
    requestParts.push({
      inline_data: {
        mime_type: mimeType,
        data: imageBase64
      }
    });
  }

  const DEADLINE_MS = 8800; // Strictly under Vercel Hobby 10s limit
  const startedAt = Date.now();
  let lastCode = 'overloaded';

  // Build attempt plan: primary model (with 1 quick retry on 503) + backup model
  const attempts = [MODEL_CANDIDATES[0], MODEL_CANDIDATES[0], MODEL_CANDIDATES[1]].filter(Boolean);

  for (let i = 0; i < attempts.length; i += 1) {
    const model = attempts[i];
    const remainingMs = DEADLINE_MS - (Date.now() - startedAt);
    if (remainingMs < 1200) {
      lastCode = 'timeout';
      break;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(6500, remainingMs));
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            contents: [{ parts: requestParts }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.15,
              maxOutputTokens: 4096
            }
          }),
          signal: controller.signal
        }
      );

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        const code = classifyError(response.status, errText);
        console.error('[parse-food] Gemini fail:', model, response.status, errText.slice(0, 220));

        // Do not overwrite an earlier overload/rate_limit with a secondary model's 404
        if (!(i > 0 && code === 'model_not_found' && lastCode !== 'overloaded')) {
          lastCode = code;
        }
        if (code === 'auth' || code === 'quota_daily') break;
        if (code === 'model_not_found' && model === attempts[i + 1]) {
          i += 1; // skip duplicate retry of a 404 model
        }
        if (
          (code === 'overloaded' || code === 'rate_limited') &&
          DEADLINE_MS - (Date.now() - startedAt) > 2000
        ) {
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
        continue;
      }

      const data = await response.json().catch(() => null);
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const textPart = [...parts].reverse().find((p) => !p.thought && typeof p.text === 'string');
      const parsed = safeParseAiJson(textPart?.text);
      if (!parsed) {
        console.error('[parse-food] Invalid/truncated JSON from', model, (textPart?.text || '').slice(0, 200));
        lastCode = 'overloaded';
        continue;
      }

      const items = sanitizeAndScaleItems(parsed.items, safeMyFoods);
      if (items.length === 0) {
        return res.status(422).json({ code: 'no_food', error: 'no_food' });
      }

      return res.status(200).json({ items, model });
    } catch (err) {
      lastCode = err.name === 'AbortError' ? 'timeout' : 'overloaded';
      console.error('[parse-food] Fetch error:', model, err?.name, err?.message);
    } finally {
      clearTimeout(timer);
    }
  }

  // Graceful fallback: if AI is temporarily overloaded/quota-limited, use our 950-item Thai DB if matched
  if (!hasImage && trimmedText && matchedRefs.length > 0) {
    const localItem = buildLocalFallbackItem(trimmedText, matchedRefs);
    if (localItem) {
      return res.status(200).json({ items: [localItem], model: 'thai-db-fallback' });
    }
  }

  const httpStatus = lastCode === 'quota_daily' || lastCode === 'rate_limited' ? 429 : 503;
  return res.status(httpStatus).json({ code: lastCode, error: lastCode });
}
