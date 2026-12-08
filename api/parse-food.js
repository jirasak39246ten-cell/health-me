const MODEL_CANDIDATES = ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { text, myFoods = [] } = req.body || {};
  if (!text || typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'กรุณาระบุรายการอาหาร' });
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

  const prompt = `
คุณคือนักโภชนาการผู้เชี่ยวชาญอาหารไทย อาหารตามสั่ง และสินค้าใน 7-11 (อ้างอิงฉลากโภชนาการไทยและกรมอนามัย)
หน้าที่: แยกข้อความที่ผู้ใช้พิมพ์แบบย่อออกเป็นรายการอาหารย่อยแต่ละรายการ พร้อมประเมินแคลอรีและสารอาหารให้แม่นยำที่สุด

กฎสำคัญ:
1. ${myFoodsContext}
2. ถ้าอาหารตรงกับคลังอาหารประจำตัวผู้ใช้ ให้ใช้ค่าต่อ 1 หน่วยจากคลังนั้นแล้วคูณตามจำนวนจริงเป๊ะๆ (เช่น กล้วยหอม 2 -> กล้วยหอม 2 ลูก = 210 kcal)
3. การตีความตัวเลขแบบย่อที่ผู้ใช้ไม่ได้พิมพ์หน่วย:
   - อาหารที่เป็นลูก/ชิ้น/ฟอง/ไม้ เช่น กล้วยหอม 2 = 2 ลูก, ขนมจีบไก่ 2 = 2 ลูก (ไม่ใช่ 2 กล่อง! ขนมจีบ 1 ลูกประมาณ 35-40 kcal), ไข่ต้ม 2 = 2 ฟอง, ลูกชิ้น 5 = 5 ลูก, หมูปิ้ง 3 = 3 ไม้
   - เนื้อสัตว์/ข้าว/ผัก ที่มีตัวเลขตั้งแต่ 30 ขึ้นไป เช่น อกไก่ 150 = 150 กรัม, ข้าวสวย 200 = 200 กรัม
   - ถ้าพิมพ์หลายอย่างติดกันในบรรทัดเดียว เช่น "กล้วยหอม 2 ขนมจีบไก่ 2" ต้องแยกออกมาเป็น 2 รายการใน items
   - ใส่หน่วยให้ชัดเจนใน food_name เสมอ (เช่น "กล้วยหอม 2 ลูก", "ขนมจีบไก่ 2 ลูก")
4. อาหารตามสั่งแบบผัด/ทอด บวกน้ำมันผัดตามจริง (~100-150 kcal) ยกเว้นระบุว่าคลีน/ไร้น้ำมัน/ต้ม/นึ่ง/ย่าง
5. ตรวจสอบความสอดคล้องของตัวเลข: calories ต้องใกล้เคียง (protein_g * 4) + (carbs_g * 4) + (fat_g * 9)
6. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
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

ข้อความจากผู้ใช้: "${text.trim()}"
`;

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
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig
            })
          }
        );

        const data = await response.json();
        if (!response.ok) {
          lastError = data?.error?.message || `Gemini API error (${model})`;
          // If thinkingConfig field isn't supported, try next thinkingVariant; if model unavailable, try next model
          if (response.status === 400 && thinkingConfig) {
            continue;
          }
          if (response.status === 404 || response.status === 400 || response.status === 403) {
            break;
          }
          return res.status(response.status).json({ error: lastError, detail: data });
        }

        const parts = data?.candidates?.[0]?.content?.parts || [];
        // Ignore thought parts (p.thought === true) and read the JSON text part
        const textPart = [...parts].reverse().find((p) => !p.thought && typeof p.text === 'string');
        const rawJson = textPart?.text;
        if (!rawJson) {
          lastError = 'AI ไม่ส่งข้อมูลกลับมา';
          break;
        }

        const parsed = JSON.parse(rawJson);
        const items = Array.isArray(parsed?.items) ? parsed.items : [];
        return res.status(200).json({ items, model, thinking: Boolean(thinkingConfig) });
      } catch (err) {
        lastError = err.message;
      }
    }
  }

  return res.status(500).json({ error: lastError || 'คำนวณไม่สำเร็จ' });
}
