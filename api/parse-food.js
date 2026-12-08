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
      ? `คลังอาหารประจำตัวผู้ใช้ (ให้ยึดค่าตามนี้เป็นหลักถ้าตรงกัน):\n${myFoods
          .map(
            (f) =>
              `- ${f.food_name}: ${f.calories} kcal, โปรตีน ${f.protein_g}g, คาร์บ ${f.carbs_g}g, ไขมัน ${f.fat_g}g (${f.serving_note || ''})`
          )
          .join('\n')}`
      : '';

  const prompt = `
คุณคือนักโภชนาการผู้เชี่ยวชาญอาหารไทยและอาหารใน 7-11
หน้าที่: แตกข้อความรายการอาหารที่ผู้ใช้พิมพ์ออกเป็นรายการย่อย พร้อมประเมินแคลอรีและสารอาหารให้แม่นยำ

กฎการประเมิน (ต้องแม่นยำที่สุด):
1. ${myFoodsContext}
2. ถ้าอาหารตรงกับคลังอาหารประจำตัวผู้ใช้ ให้ใช้ค่าต่อ 1 หน่วยจากคลังนั้นเป็นฐาน แล้วคูณตามจำนวนจริงที่ผู้ใช้พิมพ์เป๊ะๆ (เช่น กล้วยหอม 1 ลูก = 105 kcal, 2 ลูก = 210 kcal, ครึ่งลูก = 53 kcal)
3. ถ้ามีจำนวนหรือน้ำหนัก (เช่น 2 ลูก, 3 ฟอง, 1.5 ขวด, 150 กรัม, ครึ่งจาน) ต้องคูณทั้ง calories, protein_g, carbs_g, fat_g ให้ครบทุกตัว และระบุจำนวนไว้ใน food_name ให้ชัดเจน
4. อาหารตามสั่งแบบผัด/ทอด บวกน้ำมันผัดตามจริง (~100-150 kcal) ยกเว้นระบุว่าคลีน/ไร้น้ำมัน/ต้ม/นึ่ง
5. ตรวจสอบความสอดคล้องของตัวเลข: calories ควรใกล้เคียง (protein_g * 4) + (carbs_g * 4) + (fat_g * 9)
6. ตอบกลับเป็น JSON เท่านั้น ตามโครงสร้างนี้:
{
  "items": [
    {
      "food_name": "ชื่ออาหารพร้อมปริมาณ",
      "calories": 0,
      "protein_g": 0,
      "carbs_g": 0,
      "fat_g": 0
    }
  ]
}

ข้อความจากผู้ใช้: "${text.trim()}"
`;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2
          }
        })
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({
        error: data?.error?.message || 'Gemini API error',
        detail: data
      });
    }

    const rawJson = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawJson) {
      return res.status(500).json({ error: 'AI ไม่ส่งข้อมูลกลับมา', detail: data });
    }

    const parsed = JSON.parse(rawJson);
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    return res.status(200).json({ items });
  } catch (err) {
    return res.status(500).json({ error: 'คำนวณไม่สำเร็จ', detail: err.message });
  }
}
