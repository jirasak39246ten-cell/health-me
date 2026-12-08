import React from 'react';

const CONF = { low: 'ต่ำ', medium: 'กลาง', high: 'สูง' };
const REASON = {
  valid_days: 'บันทึกอาหารครบอย่างน้อย 10 วันใน 3 สัปดาห์',
  weights: 'ชั่งน้ำหนักอย่างน้อย 4 ครั้งใน 3 สัปดาห์',
  span: 'ข้อมูลน้ำหนักยังครอบคลุมช่วงเวลาไม่พอ',
  regression: 'ยังคำนวณแนวโน้มไม่ได้'
};

export default function ProfileInsights({ ctx, onApplyTarget }) {
  if (!ctx?.profileOk) return null;
  const { targets: t, adaptive: a, trend, eta } = ctx;

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="card-title">วิเคราะห์จากข้อมูลจริง</h2>
        <span className="pill">
          {t.maintenanceSource === 'measured' ? `ความมั่นใจ${CONF[a.confidence]}` : 'ใช้สูตรมาตรฐาน'}
        </span>
      </div>

      <div className="meal-list" style={{ gap: 6, fontSize: 14 }}>
        <div>
          <strong>TDEE:</strong> {t.maintenance.toLocaleString()} kcal{' '}
          <span className="muted">
            {t.maintenanceSource === 'measured' ? 'จากข้อมูลจริง' : 'จากสูตร'}
          </span>
        </div>
        {a?.status === 'insufficient' && (
          <div className="muted">ปรับ TDEE ตามจริง: {REASON[a.reason] ?? 'ข้อมูลไม่พอ'}</div>
        )}
        {a?.status === 'implausible' && (
          <div className="muted">ข้อมูลล่าสุดผันผวนสูง จึงใช้ค่าสูตรแทนชั่วคราว</div>
        )}
        {trend.slopeKgPerWeek !== null && (
          <div>
            <strong>แนวโน้มน้ำหนัก:</strong>{' '}
            {trend.slopeKgPerWeek > 0 ? '+' : ''}
            {trend.slopeKgPerWeek} กก./สัปดาห์
          </div>
        )}
        <div>
          <strong>มาโครแนะนำ:</strong> โปรตีน {t.protein_g}g • คาร์บ {t.carbs_g}g • ไขมัน{' '}
          {t.fat_g}g
        </div>
        {eta.status === 'ok' && (
          <div>
            <strong>คาดว่าถึงเป้า:</strong> ราว {eta.weeks} สัปดาห์ • {eta.etaDate}
          </div>
        )}
      </div>

      {t.warnings.map((w) => (
        <div
          key={w.id}
          className={`alert ${w.severity === 'danger' ? 'alert-error' : 'alert-warn'}`}
          style={{ marginTop: 10 }}
        >
          {w.text}
        </div>
      ))}

      {onApplyTarget && t.suggestedCalories !== t.targetCalories && (
        <button
          type="button"
          className="btn btn-soft btn-block"
          style={{ marginTop: 10 }}
          onClick={() => onApplyTarget({ calories: t.suggestedCalories, protein: t.protein_g })}
        >
          ใช้เป้าแนะนำ {t.suggestedCalories.toLocaleString()} kcal
        </button>
      )}
    </section>
  );
}
