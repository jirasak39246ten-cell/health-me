import React, { useEffect, useState, useMemo } from 'react';
import { supabase, isSupabaseConfigured } from './supabaseClient.js';

export default function BodyProfileModule({ goals, onRefreshShared }) {
  const [latestWeight, setLatestWeight] = useState(null);
  const [bodyProfile, setBodyProfile] = useState(() => {
    try {
      const saved = localStorage.getItem('healthme_body_profile');
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore storage errors
    }
    return {
      gender: 'male',
      age: 35,
      height_cm: 175,
      weight_kg: 93.5,
      activity: 1.375,
      deficit: 500
    };
  });
  const [targetWeight, setTargetWeight] = useState(goals.target_weight_kg || 92.5);
  const [toastMsg, setToastMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => {
    setTargetWeight(goals.target_weight_kg || 92.5);
  }, [goals.target_weight_kg]);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    supabase
      .from('health_logs')
      .select('weight_morning_kg')
      .not('weight_morning_kg', 'is', null)
      .order('log_date', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => {
        if (data?.weight_morning_kg != null) {
          setLatestWeight(Number(data.weight_morning_kg));
        }
      });
  }, []);

  const tdeeStats = useMemo(() => {
    const w = Number(bodyProfile.weight_kg) || 0;
    const h = Number(bodyProfile.height_cm) || 0;
    const a = Number(bodyProfile.age) || 0;
    const tw = Number(targetWeight) || w;
    if (!w || !h || !a) return null;
    const base = 10 * w + 6.25 * h - 5 * a + (bodyProfile.gender === 'male' ? 5 : -161);
    const bmr = Math.round(base);
    const tdee = Math.round(base * Number(bodyProfile.activity || 1.2));
    const deficit = Number(bodyProfile.deficit || 0);
    const recommendedCal = Math.max(1200, Math.round((tdee - deficit) / 10) * 10);
    const recommendedPro = Math.round(tw * 1.3);

    const diffKg = Number((w - tw).toFixed(1));
    const actualDeficit = Math.max(0, tdee - recommendedCal);
    // ~7,700 kcal per 1 kg body weight
    const estWeeks =
      diffKg > 0 && actualDeficit > 0
        ? Math.ceil((diffKg * 7700) / (actualDeficit * 7))
        : null;

    return { bmr, tdee, recommendedCal, recommendedPro, diffKg, estWeeks };
  }, [bodyProfile, targetWeight]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!tdeeStats) return;
    setErrMsg('');
    try {
      localStorage.setItem('healthme_body_profile', JSON.stringify(bodyProfile));
    } catch {
      // ignore
    }

    if (!supabase) return;
    const { error } = await supabase
      .from('health_goals')
      .update({
        target_weight_kg: Number(targetWeight) || 92.5,
        target_calories: tdeeStats.recommendedCal,
        target_protein_g: tdeeStats.recommendedPro,
        updated_at: new Date().toISOString()
      })
      .eq('id', goals.id || 1);

    if (error) {
      setErrMsg(error.message);
      return;
    }
    setToastMsg('บันทึกเรียบร้อย');
    setTimeout(() => setToastMsg(''), 2500);
    onRefreshShared?.();
  };

  return (
    <>
      {toastMsg && <div className="alert alert-success">{toastMsg}</div>}
      {errMsg && <div className="alert alert-error">{errMsg}</div>}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">ข้อมูลร่างกาย</h2>
          {latestWeight != null && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setBodyProfile((p) => ({ ...p, weight_kg: latestWeight }))}
            >
              ดึงน้ำหนักล่าสุด
            </button>
          )}
        </div>

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="grid-4">
            <div>
              <label className="field-label">เพศ</label>
              <select
                className="select"
                value={bodyProfile.gender}
                onChange={(e) => setBodyProfile({ ...bodyProfile, gender: e.target.value })}
              >
                <option value="male">ชาย</option>
                <option value="female">หญิง</option>
              </select>
            </div>
            <div>
              <label className="field-label">อายุ</label>
              <input
                type="number"
                className="input"
                value={bodyProfile.age}
                onChange={(e) => setBodyProfile({ ...bodyProfile, age: e.target.value })}
                required
              />
            </div>
            <div>
              <label className="field-label">ส่วนสูง</label>
              <input
                type="number"
                className="input"
                value={bodyProfile.height_cm}
                onChange={(e) => setBodyProfile({ ...bodyProfile, height_cm: e.target.value })}
                required
              />
            </div>
            <div>
              <label className="field-label">น้ำหนัก</label>
              <input
                type="number"
                step="0.1"
                className="input"
                value={bodyProfile.weight_kg}
                onChange={(e) => setBodyProfile({ ...bodyProfile, weight_kg: e.target.value })}
                required
              />
            </div>
          </div>

          <div className="grid-2">
            <div>
              <label className="field-label">กิจกรรม</label>
              <select
                className="select"
                value={bodyProfile.activity}
                onChange={(e) =>
                  setBodyProfile({ ...bodyProfile, activity: Number(e.target.value) })
                }
              >
                <option value={1.2}>น้อย</option>
                <option value={1.375}>เบา</option>
                <option value={1.55}>ปานกลาง</option>
                <option value={1.725}>หนัก</option>
              </select>
            </div>
            <div>
              <label className="field-label">เป้าหมาย</label>
              <select
                className="select"
                value={bodyProfile.deficit}
                onChange={(e) =>
                  setBodyProfile({ ...bodyProfile, deficit: Number(e.target.value) })
                }
              >
                <option value={0}>คงน้ำหนัก</option>
                <option value={300}>ลดช้า</option>
                <option value={500}>ลดมาตรฐาน</option>
              </select>
            </div>
          </div>

          <div>
            <label className="field-label">น้ำหนักเป้าหมาย</label>
            <input
              type="number"
              step="0.1"
              className="input"
              value={targetWeight}
              onChange={(e) => setTargetWeight(e.target.value)}
            />
          </div>

          {tdeeStats && (
            <>
              <div className="grid-4">
                <div className="stat-box">
                  <div className="stat-label">BMR</div>
                  <div className="stat-val">{tdeeStats.bmr.toLocaleString()}</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">TDEE</div>
                  <div className="stat-val">{tdeeStats.tdee.toLocaleString()}</div>
                </div>
                <div className="stat-box" style={{ borderColor: 'var(--primary)' }}>
                  <div className="stat-label">แคลต่อวัน</div>
                  <div className="stat-val" style={{ color: 'var(--primary)' }}>
                    {tdeeStats.recommendedCal.toLocaleString()}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">โปรตีน/วัน</div>
                  <div className="stat-val">{tdeeStats.recommendedPro}g</div>
                </div>
              </div>

              {tdeeStats.diffKg > 0 && (
                <div className="macro-pills" style={{ marginTop: 0 }}>
                  <span className="pill green">ต้องลด {tdeeStats.diffKg} kg</span>
                  {tdeeStats.estWeeks && (
                    <span className="pill">ประมาณ {tdeeStats.estWeeks} สัปดาห์</span>
                  )}
                </div>
              )}
            </>
          )}

          <button type="submit" className="btn btn-primary btn-block">
            บันทึก
          </button>
        </form>
      </section>
    </>
  );
}
