import fs from 'node:fs';

const MODEL_CANDIDATES = [
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-3-flash-preview'
];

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

/**
 * Find top matching reference entries from the 950-item Thai food DB
 * using Thai-friendly token & substring matching.
 */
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
    // Direct substring match either direction (handles Thai without spaces)
    if (cleanText.includes(baseName)) {
      score += baseName.length * 4;
    } else if (baseName.includes(cleanText) && cleanText.length >= 2) {
      score += cleanText.length * 3;
    }

    for (const tok of tokens) {
      if (baseName.includes(tok)) {
        score += tok.length * 2;
      } else if (tok.length >= 4) {
        // Check 3-char sliding chunks for compound Thai words (e.g. "ข้าวหมูกรอบ" -> "หมูกรอบ")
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

/**
 * Safety guard: if AI matched a my_foods item with qty > 1 (e.g. "กล้วยหอม 2 ลูก")
 * but accidentally returned the 1-unit calories (e.g. 105 instead of 210), multiply it.
 */
function fixMyFoodsScaling(items, myFoods) {
  if (!Array.isArray(items) || !Array.isArray(myFoods) || myFoods.length === 0) {
    return items;
  }
  return items.map((item) => {
    const name = String(item.food_name || '').trim();
    const qty = extractQty(name);
    if (!qty || qty === 1) return item;

    const matched = myFoods.find((f) =>
      name.toLowerCase().includes(String(f.food_name || '').trim().toLowerCase())
    );
    if (!matched || !matched.calories) return item;

    const returnedCal = Number(item.calories || 0);
    const singleCal = Number(matched.calories);
    if (Math.abs(returnedCal - singleCal) <= Math.max(15, singleCal * 0.12)) {
      return {
        ...item,
        calories: Math.round(singleCal * qty),
        protein_g: Number((Number(matched.protein_g || 0) * qty).toFixed(1)),
        carbs_g: Number((Number(matched.carbs_g || 0) * qty).toFixed(1)),
        fat_g: Number((Number(matched.fat_g || 0) * qty).toFixed(1))
      };
    }
    return item;
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { text = '', imageBase64 = '', mimeType = 'image/jpeg', myFoods = [] } = req.body || {};
  const trimmedText = typeof text === 'string' ? text.trim() : '';
  const hasImage = typeof imageBase64 === 'string' && imageBase64.length > 50;

  if (!trimmedText && !hasImage) {
    return res.status(400).json({ error: 'กรุณาระบุรายการอาหารหรือส่งรูปภาพ' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY' });
  }

  const myFoodsContext =
    Array.isArray(myFoods) && myFoods.length > 0
      ? `คลังอาหารประจำตัวผู้ใช้ (ให้ยึดค่าต่อ 1 หน่วยตามนี้เป็นหลักถ้าตรงกัน):\n${myFoods
          .map(
            (f) =>
              `- ${f.food_name}: ${f.calories} kcal, โปรตีน ${f.protein_g}g, คาร์บ ${f.carbs_g}g, ไขมัน ${f.fat_g}g (${f.serving_note || ''})`
          )
          .join('\n')}`
      : '';

  const thaiDb = loadThaiFoodDb();
  const matchedRefs = trimmedText ? findRelevantThaiFoods(trimmedText, thaiDb, 16) : [];
  const thaiRefContext =
    matchedRefs.length > 0
      ? `ฐานข้อมูลโภชนาการไทยอ้างอิง (ใช้ประกอบการประเมินแบบ case by case, คอลัมน์: ชื่อ | Kcal | โปรตีน | คาร์บ | ไขมัน):\n${matchedRefs
          .map((r) => `- ${r.n} [${r.cat}] | ${r.k} | ${r.p} | ${r.c} | ${r.f}`)
          .join('\n')}`
      : '';

  const imageInstructions = hasImage
    ? `
คำสั่งสำหรับรูปภาพที่แนบมา:
- ถ้ารูปเป็น "ฉลากข้อมูลโภชนาการ / หลังซอง 7-11": ให้อ่านชื่อสินค้าและตัวเลข พลังงานทั้งหมด (kcal), โปรตีน, คาร์โบไฮเดรต, ไขมัน ตามฉลากจริงอย่างแม่นยำ (ถ้ากินทั้งซองและฉลากระบุหลายหน่วยบริโภค ให้คูณให้เรียบร้อย)
- ถ้ารูปเป็น "จานอาหาร / เครื่องดื่ม": ให้ระบุรายการอาหารทุกอย่างที่เห็นในรูป กะปริมาณตามความเป็นจริง และคำนวณแคลอรีและสารอาหารให้แม่นยำ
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
${imageInstructions}
7. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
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
`;

  const requestParts = [{ text: prompt }];
  if (hasImage) {
    requestParts.push({
      inline_data: {
        mime_type: mimeType || 'image/jpeg',
        data: imageBase64
      }
    });
  }

  let lastError = null;

  for (const model of MODEL_CANDIDATES) {
    const thinkingVariants = model.startsWith('gemini-3')
      ? [{ thinkingLevel: 'medium' }, { thinkingBudget: 2048 }, null]
      : [{ thinkingBudget: 2048 }, null];

    for (const thinkingConfig of thinkingVariants) {
      try {
        const generationConfig = {
          responseMimeType: 'application/json',
          temperature: 0.1,
          ...(thinkingConfig ? { thinkingConfig } : {})
        };

        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: requestParts }],
              generationConfig
            })
          }
        );

        const data = await response.json();
        if (!response.ok) {
          lastError = data?.error?.message || `Gemini API error (${model})`;
          if (response.status === 400 && thinkingConfig) {
            continue;
          }
          // On high demand (503), rate limit (429), or unavailable (404/403/5xx), fall back to next model
          if (
            response.status === 503 ||
            response.status === 429 ||
            response.status >= 500 ||
            response.status === 404 ||
            response.status === 400 ||
            response.status === 403
          ) {
            break;
          }
          return res.status(response.status).json({ error: lastError, detail: data });
        }

        const parts = data?.candidates?.[0]?.content?.parts || [];
        const textPart = [...parts].reverse().find((p) => !p.thought && typeof p.text === 'string');
        const rawJson = textPart?.text;
        if (!rawJson) {
          lastError = 'AI ไม่ส่งข้อมูลกลับมา';
          break;
        }

        const parsed = JSON.parse(rawJson);
        const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
        const items = fixMyFoodsScaling(rawItems, myFoods);
        return res.status(200).json({
          items,
          model,
          refMatches: matchedRefs.length
        });
      } catch (err) {
        lastError = err.message;
      }
    }
  }

  return res.status(500).json({ error: lastError || 'คำนวณไม่สำเร็จ' });
}
