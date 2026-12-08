import React, { useEffect, useState, useMemo } from 'react';
import { supabase, isSupabaseConfigured, shiftDateString, getLocalDateString } from './supabaseClient.js';
import { useCoachData, PROFILE_EVENT } from './coach/useCoachData.js';
import ProfileInsights from './coach/ProfileInsights.jsx';

const PROFILE_KEY = 'healthme_body_profile';

/**
 * Dynamic week-by-week physiological weight-loss simulation.
 * Accounts for BMR/TDEE decreasing slightly as weight drops + mild metabolic adaptation (~6%).
 */
function simulateWeeksToTarget({ gender, age, heightCm, startWeight, targetWeight, activityFactor, dailyCal }) {
  const diff = startWeight - targetWeight;
  if (Math.abs(diff) < 0.1) return { weeks: 0, etaLabel: 'ถึงเป้าแล้ว' };

  let w = startWeight;
  const maxWeeks = 104;
  let weeks = 0;

  for (let wk = 1; wk <= maxWeeks; wk += 1) {
    const bmr = 10 * w + 6.25 * heightCm - 5 * age + (gender === 'male' ? 5 : -161);
    // Mild metabolic adaptation (~6%) after week 4 during sustained deficit
    const adaptFactor = diff > 0 && wk > 4 ? 0.94 : 1;
    const tdee = bmr * activityFactor * adaptFactor;
    const weeklyNet = (tdee - dailyCal) * 7;

    if (diff > 0 && weeklyNet <= 50) return { weeks: null, etaLabel: 'ปรับแคลลงเล็กน้อย' };
    if (diff < 0 && weeklyNet >= -50) return { weeks: null, etaLabel: 'ปรับแคลขึ้นเล็กน้อย' };

    w -= weeklyNet / 7700;
    weeks = wk;
    if ((diff > 0 && w <= targetWeight) || (diff < 0 && w >= targetWeight)) {
      break;
    }
  }

  const etaDate = new Date();
  etaDate.setDate(etaDate.getDate() + weeks * 7);
  const etaLabel = etaDate.toLocaleDateString('th-TH', {
    day: 'numeric',
    month: 'short',
    year: '2-digit'
  });
  return { weeks, etaLabel };
}

export default function BodyProfileModule({ goals, myFoods = [], onRefreshShared }) {
  const todayStr = getLocalDateString();
  const { ctx: coachCtx, reload: reloadCoach } = useCoachData({
    date: todayStr,
    goals,
    myFoods
  });
  const [latestWeight, setLatestWeight] = useState(null);
  const [weeklyWorkouts, setWeeklyWorkouts] = useState(0);
  const [actualAvgCal, setActualAvgCal] = useState(null);
  const [loggedDaysCount, setLoggedDaysCount] = useState(0);
  const [bodyProfile, setBodyProfile] = useState(() => {
    try {
      const saved = localStorage.getItem(PROFILE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          gender: parsed.gender || 'male',
          age: parsed.age || 35,
          height_cm: parsed.height_cm || 175,
          weight_kg: parsed.weight_kg || 93.5
        };
      }
    } catch {
      // ignore
    }
    return {
      gender: 'male',
      age: 35,
      height_cm: 175,
      weight_kg: 93.5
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
    const since14 = shiftDateString(getLocalDateString(), -13);

    Promise.all([
      supabase
        .from('health_logs')
        .select('weight_morning_kg')
        .not('weight_morning_kg', 'is', null)
        .order('log_date', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase.from('workouts').select('id').gte('workout_date', since14),
      supabase.from('meals').select('log_date, calories').gte('log_date', since14)
    ]).then(([weightRes, workoutRes, mealsRes]) => {
      if (weightRes.data?.weight_morning_kg != null) {
        setLatestWeight(Number(weightRes.data.weight_morning_kg));
      }
      if (workoutRes.data) {
        setWeeklyWorkouts(workoutRes.data.length / 2);
      }
      if (Array.isArray(mealsRes.data) && mealsRes.data.length > 0) {
        const byDay = new Map();
        mealsRes.data.forEach((m) => {
          byDay.set(m.log_date, (byDay.get(m.log_date) || 0) + Number(m.calories || 0));
        });
        const totals = Array.from(byDay.values()).filter((v) => v > 0);
        if (totals.length > 0) {
          setLoggedDaysCount(totals.length);
          setActualAvgCal(Math.round(totals.reduce((a, b) => a + b, 0) / totals.length));
        }
      }
    });
  }, []);

  const analysis = useMemo(() => {
    const w = Number(bodyProfile.weight_kg) || 0;
    const h = Number(bodyProfile.height_cm) || 0;
    const a = Number(bodyProfile.age) || 0;
    const tw = Number(targetWeight) || w;
    if (!w || !h || !a) return null;

    // Auto-estimate activity factor from actual logged workouts (no manual dropdown needed)
    let activityFactor = 1.25;
    if (weeklyWorkouts >= 5.5) activityFactor = 1.65;
    else if (weeklyWorkouts >= 3.5) activityFactor = 1.5;
    else if (weeklyWorkouts >= 1.5) activityFactor = 1.375;

    const bmr = Math.round(
      10 * w + 6.25 * h - 5 * a + (bodyProfile.gender === 'male' ? 5 : -161)
    );
    const tdee = Math.round(bmr * activityFactor);

    const diffKg = Number((w - tw).toFixed(1));
    let recommendedCal = tdee;
    if (diffKg > 0.1) {
      // Safe sustainable deficit: 500 kcal/day, never below BMR
      recommendedCal = Math.max(bmr, Math.round((tdee - 500) / 10) * 10);
    } else if (diffKg < -0.1) {
      recommendedCal = Math.round((tdee + 300) / 10) * 10;
    }

    const recommendedPro = Math.min(160, Math.max(90, Math.round(tw * 1.4)));

    const sim = simulateWeeksToTarget({
      gender: bodyProfile.gender,
      age: a,
      heightCm: h,
      startWeight: w,
      targetWeight: tw,
      activityFactor,
      dailyCal: recommendedCal
    });

    // Real-world ETA based on actual average logged calories (when >= 3 days logged)
    const realSim =
      loggedDaysCount >= 3 && actualAvgCal
        ? simulateWeeksToTarget({
            gender: bodyProfile.gender,
            age: a,
            heightCm: h,
            startWeight: w,
            targetWeight: tw,
            activityFactor,
            dailyCal: actualAvgCal
          })
        : null;

    return {
      bmr,
      tdee,
      recommendedCal,
      recommendedPro,
      diffKg,
      weeks: sim.weeks,
      etaLabel: sim.etaLabel,
      realWeeks: realSim?.weeks ?? null,
      realEtaLabel: realSim?.etaLabel ?? null
    };
  }, [bodyProfile, targetWeight, weeklyWorkouts, actualAvgCal, loggedDaysCount]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (!analysis) return;
    setErrMsg('');

    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(bodyProfile));
      window.dispatchEvent(new Event(PROFILE_EVENT));
    } catch {
      // ignore
    }

    if (!supabase) return;
    const todayStr = getLocalDateString();
    const [{ error }, { error: logErr }] = await Promise.all([
      supabase
        .from('health_goals')
        .update({
          target_weight_kg: Number(targetWeight) || 92.5,
          target_calories: analysis.recommendedCal,
          target_protein_g: analysis.recommendedPro,
          updated_at: new Date().toISOString()
        })
        .eq('id', goals.id || 1),
      supabase
        .from('health_logs')
        .upsert(
          {
            log_date: todayStr,
            weight_morning_kg: Number(bodyProfile.weight_kg)
          },
          { onConflict: 'log_date' }
        )
    ]);

    if (error || logErr) {
      setErrMsg((error || logErr).message);
      return;
    }
    setToastMsg('บันทึกเรียบร้อย');
    setTimeout(() => setToastMsg(''), 2500);
    reloadCoach();
    onRefreshShared?.();
  };

  const handleApplySuggested = async ({ calories, protein }) => {
    if (!supabase) return;
    if (!window.confirm(`เปลี่ยนเป้าเป็น ${calories} kcal / โปรตีน ${protein}g ใช่ไหม?`)) return;
    const { error } = await supabase
      .from('health_goals')
      .update({
        target_calories: calories,
        target_protein_g: protein,
        updated_at: new Date().toISOString()
      })
      .eq('id', goals.id || 1);
    if (!error) {
      setToastMsg('อัปเดตเป้าแนะนำแล้ว');
      setTimeout(() => setToastMsg(''), 2500);
      reloadCoach();
      onRefreshShared?.();
    }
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

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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

              {analysis.diffKg > 0.1 && (
                <div className="macro-pills" style={{ marginTop: 0 }}>
                  <span className="pill green">ต้องลด {analysis.diffKg} kg</span>
                  {analysis.weeks != null && (
                    <span className="pill">
                      ตามแผน ~{analysis.weeks} สัปดาห์ • {analysis.etaLabel}
                    </span>
                  )}
                </div>
              )}

              {loggedDaysCount >= 3 && actualAvgCal != null && (
                <div className="alert alert-info" style={{ padding: '9px 12px', fontSize: 13 }}>
                  กินจริง {loggedDaysCount} วันล่าสุดเฉลี่ย <strong>{actualAvgCal.toLocaleString()} kcal/วัน</strong>
                  {analysis.diffKg > 0.1 && analysis.realWeeks != null
                    ? ` → คาดว่าจะถึงเป้าใน ~${analysis.realWeeks} สัปดาห์ (${analysis.realEtaLabel})`
                    : analysis.diffKg > 0.1 && actualAvgCal >= analysis.tdee
                      ? ' → สูงกว่า TDEE ยังไม่เกิดการลดน้ำหนัก แนะนำคุมให้ใกล้เป้า'
                      : ''}
                </div>
              )}
            </>
          )}

          <button type="submit" className="btn btn-primary btn-block">
            บันทึก
          </button>

          <div className="muted" style={{ fontSize: 12, textAlign: 'center' }}>
            ค่าคำนวณเป็นการประมาณการเบื้องต้น ไม่ใช่คำแนะนำทางการแพทย์
          </div>
        </form>
      </section>

      <ProfileInsights ctx={coachCtx} onApplyTarget={handleApplySuggested} />
    </>
  );
}
