import React, { useEffect, useState, useMemo } from 'react';
import { supabase, isSupabaseConfigured, getLocalDateString } from './supabaseClient.js';

const PROFILE_KEY = 'healthme_body_profile';
const SNAPSHOTS_KEY = 'healthme_body_snapshots';

export default function BodyProfileModule({ goals, onRefreshShared }) {
  const [latestWeight, setLatestWeight] = useState(null);
  const [bodyProfile, setBodyProfile] = useState(() => {
    try {
      const saved = localStorage.getItem(PROFILE_KEY);
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return {
      gender: 'male',
      age: 35,
      height_cm: 175,
      weight_kg: 93.5,
      body_fat_pct: '',
      smm_kg: '',
      vo2_max: '',
      activity: 1.375,
      deficit: 500
    };
  });
  const [snapshots, setSnapshots] = useState(() => {
    try {
      const saved = localStorage.getItem(SNAPSHOTS_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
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

  // Evidence-based calculation:
  // - Uses Katch-McArdle when Body Fat % is known (more accurate for high fat/muscle variance)
  // - Falls back to Mifflin-St Jeor otherwise
  // - Enforces safe calorie floor at BMR to avoid severe Metabolic Adaptation
  // - Computes protein from Lean Body Mass (2.0g/kg LBM) when BF% is known
  const analysis = useMemo(() => {
    const w = Number(bodyProfile.weight_kg) || 0;
    const h = Number(bodyProfile.height_cm) || 0;
    const a = Number(bodyProfile.age) || 0;
    const tw = Number(targetWeight) || w;
    const bf = bodyProfile.body_fat_pct !== '' ? Number(bodyProfile.body_fat_pct) : null;
    if (!w || !h || !a) return null;

    let bmr;
    let formula = 'Mifflin-St Jeor';
    let lbm = null;
    let bfm = null;

    if (bf != null && bf > 3 && bf < 65) {
      bfm = Number(((w * bf) / 100).toFixed(1));
      lbm = Number((w - bfm).toFixed(1));
      bmr = Math.round(370 + 21.6 * lbm);
      formula = 'Katch-McArdle';
    } else {
      const base = 10 * w + 6.25 * h - 5 * a + (bodyProfile.gender === 'male' ? 5 : -161);
      bmr = Math.round(base);
    }

    const tdee = Math.round(bmr * Number(bodyProfile.activity || 1.2));
    const requestedDeficit = Number(bodyProfile.deficit || 0);
    const rawTargetCal = tdee - requestedDeficit;
    const clampedAtBmr = requestedDeficit > 0 && rawTargetCal < bmr;
    const recommendedCal = Math.max(bmr, Math.round(rawTargetCal / 10) * 10);

    // Protein: 2.0g/kg LBM if BF% provided, else 1.4g/kg target weight (clamped 90-180g)
    const recommendedPro = lbm
      ? Math.round(lbm * 2.0)
      : Math.min(180, Math.max(90, Math.round(tw * 1.4)));

    const diffKg = Number((w - tw).toFixed(1));
    const actualDeficit = Math.max(0, tdee - recommendedCal);
    const estWeeks =
      diffKg > 0 && actualDeficit > 0
        ? Math.ceil((diffKg * 7700) / (actualDeficit * 7))
        : null;

    // Metabolic Flexibility check against previous saved snapshot
    let metabolicAlert = '';
    if (snapshots.length >= 1) {
      const prev = snapshots[snapshots.length - 1];
      const curSmm = bodyProfile.smm_kg !== '' ? Number(bodyProfile.smm_kg) : null;
      if (
        prev.smm_kg != null &&
        curSmm != null &&
        prev.body_fat_pct != null &&
        bf != null &&
        curSmm < prev.smm_kg &&
        bf > prev.body_fat_pct
      ) {
        metabolicAlert = 'กล้ามเนื้อลดลงและไขมันเพิ่ม แนะนำพักเบรกไดเอตที่ระดับ TDEE 1-2 สัปดาห์';
      } else if (prev.bmr && bmr < prev.bmr - 80) {
        metabolicAlert = 'BMR ลดลงชัดเจน แนะนำกินระดับ TDEE ชั่วคราวเพื่อฟื้นฟูการเผาผลาญ';
      }
    }

    return {
      bmr,
      tdee,
      recommendedCal,
      recommendedPro,
      lbm,
      bfm,
      formula,
      diffKg,
      estWeeks,
      clampedAtBmr,
      metabolicAlert
    };
  }, [bodyProfile, targetWeight, snapshots]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!analysis) return;
    setErrMsg('');

    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(bodyProfile));
      const snap = {
        date: getLocalDateString(),
        weight_kg: Number(bodyProfile.weight_kg),
        body_fat_pct: bodyProfile.body_fat_pct !== '' ? Number(bodyProfile.body_fat_pct) : null,
        smm_kg: bodyProfile.smm_kg !== '' ? Number(bodyProfile.smm_kg) : null,
        vo2_max: bodyProfile.vo2_max !== '' ? Number(bodyProfile.vo2_max) : null,
        bmr: analysis.bmr
      };
      const nextSnaps = [...snapshots.filter((s) => s.date !== snap.date), snap].slice(-12);
      setSnapshots(nextSnaps);
      localStorage.setItem(SNAPSHOTS_KEY, JSON.stringify(nextSnaps));
    } catch {
      // ignore
    }

    if (!supabase) return;
    const { error } = await supabase
      .from('health_goals')
      .update({
        target_weight_kg: Number(targetWeight) || 92.5,
        target_calories: analysis.recommendedCal,
        target_protein_g: analysis.recommendedPro,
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

          {/* Optional BIA / Smartwatch Metrics for high-accuracy Katch-McArdle & Metabolic Tracking */}
          <div className="grid-3">
            <div>
              <label className="field-label">% ไขมัน</label>
              <input
                type="number"
                step="0.1"
                className="input"
                placeholder="เช่น 28"
                value={bodyProfile.body_fat_pct ?? ''}
                onChange={(e) =>
                  setBodyProfile({ ...bodyProfile, body_fat_pct: e.target.value })
                }
              />
            </div>
            <div>
              <label className="field-label">กล้ามเนื้อ SMM</label>
              <input
                type="number"
                step="0.1"
                className="input"
                placeholder="เช่น 36.5"
                value={bodyProfile.smm_kg ?? ''}
                onChange={(e) => setBodyProfile({ ...bodyProfile, smm_kg: e.target.value })}
              />
            </div>
            <div>
              <label className="field-label">VO2 Max</label>
              <input
                type="number"
                step="0.1"
                className="input"
                placeholder="เช่น 40"
                value={bodyProfile.vo2_max ?? ''}
                onChange={(e) => setBodyProfile({ ...bodyProfile, vo2_max: e.target.value })}
              />
            </div>
          </div>

          <div className="grid-3">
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
              <label className="field-label">โหมดคุมอาหาร</label>
              <select
                className="select"
                value={bodyProfile.deficit}
                onChange={(e) =>
                  setBodyProfile({ ...bodyProfile, deficit: Number(e.target.value) })
                }
              >
                <option value={0}>พักเบรก / คงน้ำหนัก</option>
                <option value={500}>ลดมาตรฐาน -500</option>
                <option value={750}>ลดเข้มข้น -750</option>
              </select>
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
          </div>

          {analysis && (
            <>
              <div className="grid-4">
                <div className="stat-box">
                  <div className="stat-label">BMR</div>
                  <div className="stat-val">{analysis.bmr.toLocaleString()}</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">TDEE</div>
                  <div className="stat-val">{analysis.tdee.toLocaleString()}</div>
                </div>
                <div className="stat-box" style={{ borderColor: 'var(--primary)' }}>
                  <div className="stat-label">แคลต่อวัน</div>
                  <div className="stat-val" style={{ color: 'var(--primary)' }}>
                    {analysis.recommendedCal.toLocaleString()}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">โปรตีน/วัน</div>
                  <div className="stat-val">{analysis.recommendedPro}g</div>
                </div>
              </div>

              <div className="macro-pills" style={{ marginTop: 0 }}>
                <span className="pill">{analysis.formula}</span>
                {analysis.lbm != null && <span className="pill">LBM {analysis.lbm} kg</span>}
                {analysis.bfm != null && <span className="pill">ไขมัน {analysis.bfm} kg</span>}
                {analysis.diffKg > 0 && (
                  <span className="pill green">ต้องลด {analysis.diffKg} kg</span>
                )}
                {analysis.estWeeks && (
                  <span className="pill">~{analysis.estWeeks} สัปดาห์</span>
                )}
              </div>

              {analysis.clampedAtBmr && (
                <div className="alert alert-warn">
                  ปรับแคลอรีไม่ให้ต่ำกว่า BMR เพื่อป้องกันระบบเผาผลาญลดลง
                </div>
              )}

              {analysis.metabolicAlert && (
                <div className="alert alert-warn">{analysis.metabolicAlert}</div>
              )}

              {analysis.estWeeks >= 8 && (
                <div className="alert alert-info">
                  แนะนำทำ Diet Break กินเท่า TDEE 1-2 สัปดาห์ ทุกๆ 6-8 สัปดาห์ เพื่อป้องกันน้ำหนักนิ่ง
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
