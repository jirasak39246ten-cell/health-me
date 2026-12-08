import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  supabase,
  isSupabaseConfigured,
  getLocalDateString,
  shiftDateString,
  formatThaiDate
} from './supabaseClient.js';

const STORAGE_BUCKET = 'health-reports';

function WeightCaloriesChart({ series, targetWeight, targetCalories }) {
  if (!series || series.length === 0) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        ยังไม่มีข้อมูลสำหรับแสดงกราฟ ลองบันทึกมื้ออาหารหรือน้ำหนักอย่างน้อย 1 วัน
      </p>
    );
  }

  const width = Math.max(540, series.length * 46);
  const height = 230;
  const padL = 44;
  const padR = 46;
  const padT = 20;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const weights = series
    .flatMap((d) => [d.morningWeight, d.eveningWeight, targetWeight])
    .filter((v) => v != null && !Number.isNaN(v));
  const minW = weights.length ? Math.floor(Math.min(...weights) - 1) : 85;
  const maxW = weights.length ? Math.ceil(Math.max(...weights) + 1) : 100;
  const wSpan = Math.max(1, maxW - minW);

  const maxCal = Math.max(
    targetCalories * 1.2,
    ...series.map((d) => d.calories || 0),
    2000
  );

  const xAt = (idx) =>
    series.length === 1 ? padL + plotW / 2 : padL + (idx / (series.length - 1)) * plotW;
  const yWeight = (w) => padT + plotH - ((w - minW) / wSpan) * plotH;
  const yCal = (c) => padT + plotH - (c / maxCal) * plotH;

  const buildPath = (key) => {
    const pts = series
      .map((d, i) => (d[key] != null ? `${xAt(i)},${yWeight(d[key])}` : null))
      .filter(Boolean);
    return pts.length > 0 ? `M ${pts.join(' L ')}` : '';
  };

  const morningPath = buildPath('morningWeight');
  const eveningPath = buildPath('eveningWeight');
  const targetWeightY = yWeight(targetWeight);
  const targetCalY = yCal(targetCalories);
  const barW = Math.min(20, Math.max(8, plotW / Math.max(series.length * 1.8, 4)));

  return (
    <div className="chart-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', minWidth: Math.min(width, 540), height: 'auto' }}
      >
        {/* Horizontal grid */}
        {[0, 0.5, 1].map((r) => {
          const y = padT + plotH * r;
          return (
            <line
              key={r}
              x1={padL}
              y1={y}
              x2={width - padR}
              y2={y}
              stroke="#e2e8f0"
              strokeWidth="1"
            />
          );
        })}

        {/* Target Weight Dashed Line */}
        <line
          x1={padL}
          y1={targetWeightY}
          x2={width - padR}
          y2={targetWeightY}
          stroke="#0f766e"
          strokeWidth="1.2"
          strokeDasharray="4 4"
        />

        {/* Target Calories Dashed Line */}
        <line
          x1={padL}
          y1={targetCalY}
          x2={width - padR}
          y2={targetCalY}
          stroke="#f59e0b"
          strokeWidth="1.2"
          strokeDasharray="3 3"
        />

        {/* Calorie Bars */}
        {series.map((d, i) => {
          if (!d.calories) return null;
          const y = yCal(d.calories);
          const h = padT + plotH - y;
          return (
            <rect
              key={d.date}
              x={xAt(i) - barW / 2}
              y={y}
              width={barW}
              height={Math.max(2, h)}
              rx="3"
              fill={d.calories > targetCalories ? 'rgba(245, 158, 11, 0.35)' : 'rgba(20, 184, 166, 0.25)'}
            />
          );
        })}

        {/* Weight Lines */}
        {morningPath && (
          <path d={morningPath} fill="none" stroke="#0f766e" strokeWidth="2.5" />
        )}
        {eveningPath && (
          <path
            d={eveningPath}
            fill="none"
            stroke="#2563eb"
            strokeWidth="2"
            strokeDasharray="4 2"
          />
        )}

        {/* Weight Dots & X Labels */}
        {series.map((d, i) => {
          const x = xAt(i);
          const showLabel =
            series.length <= 10 || i === 0 || i === series.length - 1 || i % Math.ceil(series.length / 7) === 0;
          return (
            <g key={`pt-${d.date}`}>
              {d.morningWeight != null && (
                <circle cx={x} cy={yWeight(d.morningWeight)} r="3.5" fill="#0f766e" />
              )}
              {d.eveningWeight != null && (
                <circle cx={x} cy={yWeight(d.eveningWeight)} r="3" fill="#2563eb" />
              )}
              {showLabel && (
                <text
                  x={x}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize="10"
                  fill="#64748b"
                >
                  {d.date.slice(5)}
                </text>
              )}
            </g>
          );
        })}

        {/* Left Y Axis (Weight) */}
        <text x={4} y={padT + 8} fontSize="10" fill="#0f766e">
          {maxW} kg
        </text>
        <text x={4} y={padT + plotH} fontSize="10" fill="#0f766e">
          {minW} kg
        </text>

        {/* Right Y Axis (Calories) */}
        <text x={width - 4} y={padT + 8} textAnchor="end" fontSize="10" fill="#d97706">
          {Math.round(maxCal)} kcal
        </text>
        <text x={width - 4} y={padT + plotH} textAnchor="end" fontSize="10" fill="#d97706">
          0 kcal
        </text>
      </svg>

      <div className="macro-pills" style={{ marginTop: 6 }}>
        <span className="pill">🟢 น้ำหนักเช้า</span>
        <span className="pill">🔵 น้ำหนักเย็น</span>
        <span className="pill">🟩 แท่ง: แคลอรี/วัน</span>
        <span className="pill">--- เป้า {targetWeight} kg</span>
      </div>
    </div>
  );
}

export default function HealthReportModule({ goals, myFoods, onRefreshShared }) {
  const [rangeDays, setRangeDays] = useState(14);
  const [logs, setLogs] = useState([]);
  const [meals, setMeals] = useState([]);
  const [workouts, setWorkouts] = useState([]);

  // Goal edit form
  const [goalForm, setGoalForm] = useState({
    target_weight_kg: goals.target_weight_kg,
    target_calories: goals.target_calories,
    target_protein_g: goals.target_protein_g,
    alcohol_free_start_date: goals.alcohol_free_start_date
  });

  // my_foods management
  const [foodSearch, setFoodSearch] = useState('');
  const [newFood, setNewFood] = useState({
    food_name: '',
    calories: '',
    protein_g: '',
    carbs_g: '',
    fat_g: '',
    serving_note: ''
  });
  const [editingFoodId, setEditingFoodId] = useState(null);
  const [editFoodForm, setEditFoodForm] = useState({});

  // PDF storage
  const [pdfFiles, setPdfFiles] = useState([]);
  const [pdfError, setPdfError] = useState('');
  const [uploadingPdf, setUploadingPdf] = useState(false);

  const [toastMsg, setToastMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => {
    setGoalForm({
      target_weight_kg: goals.target_weight_kg,
      target_calories: goals.target_calories,
      target_protein_g: goals.target_protein_g,
      alcohol_free_start_date: goals.alcohol_free_start_date
    });
  }, [goals]);

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3200);
  };

  const fetchReportData = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) return;
    try {
      const today = getLocalDateString();
      const startDate = rangeDays > 0 ? shiftDateString(today, -(rangeDays - 1)) : '2020-01-01';

      const [logsRes, mealsRes, workoutsRes] = await Promise.all([
        supabase
          .from('health_logs')
          .select('*')
          .gte('log_date', startDate)
          .order('log_date', { ascending: true }),
        supabase
          .from('meals')
          .select('log_date, calories, protein_g')
          .gte('log_date', startDate)
          .order('log_date', { ascending: true }),
        supabase
          .from('workouts')
          .select('workout_date, distance_m, duration_sec')
          .gte('workout_date', startDate)
      ]);

      if (logsRes.error) throw logsRes.error;
      if (mealsRes.error) throw mealsRes.error;
      if (workoutsRes.error) throw workoutsRes.error;

      setLogs(logsRes.data || []);
      setMeals(mealsRes.data || []);
      setWorkouts(workoutsRes.data || []);
    } catch (err) {
      setErrMsg(`โหลดรายงานไม่สำเร็จ: ${err.message}`);
    }
  }, [rangeDays]);

  const fetchPdfs = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) return;
    setPdfError('');
    try {
      const { data, error } = await supabase.storage.from(STORAGE_BUCKET).list('', {
        limit: 50,
        sortBy: { column: 'created_at', order: 'desc' }
      });
      if (error) throw error;
      setPdfFiles((data || []).filter((f) => f.name && !f.name.startsWith('.')));
    } catch (err) {
      setPdfError(err.message);
    }
  }, []);

  useEffect(() => {
    fetchReportData();
    fetchPdfs();
  }, [fetchReportData, fetchPdfs]);

  // Build unified series by date
  const chartSeries = useMemo(() => {
    const map = new Map();
    logs.forEach((l) => {
      map.set(l.log_date, {
        date: l.log_date,
        morningWeight: l.weight_morning_kg != null ? Number(l.weight_morning_kg) : null,
        eveningWeight: l.weight_evening_kg != null ? Number(l.weight_evening_kg) : null,
        calories: 0,
        protein: 0
      });
    });
    meals.forEach((m) => {
      const existing = map.get(m.log_date) || {
        date: m.log_date,
        morningWeight: null,
        eveningWeight: null,
        calories: 0,
        protein: 0
      };
      existing.calories += Number(m.calories || 0);
      existing.protein += Number(m.protein_g || 0);
      map.set(m.log_date, existing);
    });
    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [logs, meals]);

  const summary = useMemo(() => {
    const mealDays = chartSeries.filter((d) => d.calories > 0);
    const avgCal = mealDays.length
      ? Math.round(mealDays.reduce((s, d) => s + d.calories, 0) / mealDays.length)
      : 0;
    const avgPro = mealDays.length
      ? (mealDays.reduce((s, d) => s + d.protein, 0) / mealDays.length).toFixed(1)
      : '0';

    const weightDays = chartSeries.filter((d) => d.morningWeight != null);
    const latestWeight = weightDays.length
      ? weightDays[weightDays.length - 1].morningWeight
      : null;

    const totalDistKm = (
      workouts.reduce((s, w) => s + Number(w.distance_m || 0), 0) / 1000
    ).toFixed(1);

    return { avgCal, avgPro, latestWeight, totalDistKm };
  }, [chartSeries, workouts]);

  const handleSaveGoals = async (e) => {
    e.preventDefault();
    if (!supabase) return;
    const { error } = await supabase
      .from('health_goals')
      .update({
        target_weight_kg: Number(goalForm.target_weight_kg),
        target_calories: Number(goalForm.target_calories),
        target_protein_g: Number(goalForm.target_protein_g),
        alcohol_free_start_date: goalForm.alcohol_free_start_date,
        updated_at: new Date().toISOString()
      })
      .eq('id', goals.id || 1);

    if (error) {
      setErrMsg(`บันทึกเป้าหมายไม่สำเร็จ: ${error.message}`);
      return;
    }
    showToast('อัปเดตเป้าหมายส่วนตัวแล้ว');
    onRefreshShared?.();
  };

  const handleAddMyFood = async (e) => {
    e.preventDefault();
    if (!supabase || !newFood.food_name.trim()) return;
    const { error } = await supabase.from('my_foods').insert({
      food_name: newFood.food_name.trim(),
      calories: Math.round(Number(newFood.calories) || 0),
      protein_g: Number(newFood.protein_g) || 0,
      carbs_g: Number(newFood.carbs_g) || 0,
      fat_g: Number(newFood.fat_g) || 0,
      serving_note: newFood.serving_note.trim() || null
    });
    if (error) {
      setErrMsg(`เพิ่มเมนูไม่สำเร็จ: ${error.message}`);
      return;
    }
    setNewFood({
      food_name: '',
      calories: '',
      protein_g: '',
      carbs_g: '',
      fat_g: '',
      serving_note: ''
    });
    showToast('เพิ่มเมนูในคลังแล้ว');
    onRefreshShared?.();
  };

  const handleSaveEditMyFood = async (id) => {
    if (!supabase) return;
    const { error } = await supabase
      .from('my_foods')
      .update({
        food_name: editFoodForm.food_name.trim(),
        calories: Math.round(Number(editFoodForm.calories) || 0),
        protein_g: Number(editFoodForm.protein_g) || 0,
        carbs_g: Number(editFoodForm.carbs_g) || 0,
        fat_g: Number(editFoodForm.fat_g) || 0,
        serving_note: editFoodForm.serving_note || null
      })
      .eq('id', id);
    if (error) {
      setErrMsg(`แก้ไขเมนูไม่สำเร็จ: ${error.message}`);
      return;
    }
    setEditingFoodId(null);
    showToast('อัปเดตเมนูในคลังแล้ว');
    onRefreshShared?.();
  };

  const handleDeleteMyFood = async (id) => {
    if (!supabase) return;
    const { error } = await supabase.from('my_foods').delete().eq('id', id);
    if (!error) {
      showToast('ลบเมนูจากคลังแล้ว');
      onRefreshShared?.();
    }
  };

  const handleUploadPdf = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !supabase) return;
    setUploadingPdf(true);
    setPdfError('');
    try {
      const safeName = `${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      const { error } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(safeName, file, { contentType: 'application/pdf' });
      if (error) throw error;
      showToast('อัปโหลดผลตรวจ PDF แล้ว');
      fetchPdfs();
    } catch (err) {
      setPdfError(err.message);
    } finally {
      setUploadingPdf(false);
      e.target.value = '';
    }
  };

  const handleOpenPdf = async (fileName) => {
    if (!supabase) return;
    const { data } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(fileName);
    if (data?.publicUrl) {
      window.open(data.publicUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleDeletePdf = async (fileName) => {
    if (!supabase) return;
    const { error } = await supabase.storage.from(STORAGE_BUCKET).remove([fileName]);
    if (!error) {
      showToast('ลบไฟล์ PDF แล้ว');
      fetchPdfs();
    }
  };

  const filteredFoods = myFoods.filter((f) =>
    f.food_name.toLowerCase().includes(foodSearch.trim().toLowerCase())
  );

  return (
    <>
      {toastMsg && <div className="alert alert-success">{toastMsg}</div>}
      {errMsg && <div className="alert alert-error">{errMsg}</div>}

      {/* Summary & Chart */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">📈 แนวโน้มน้ำหนัก & แคลอรี</h2>
          <select
            className="select"
            style={{ width: 'auto', minHeight: 36, padding: '4px 10px' }}
            value={rangeDays}
            onChange={(e) => setRangeDays(Number(e.target.value))}
          >
            <option value={7}>7 วัน</option>
            <option value={14}>14 วัน</option>
            <option value={30}>30 วัน</option>
            <option value={0}>ทั้งหมด</option>
          </select>
        </div>

        <div className="grid-4" style={{ marginBottom: 14 }}>
          <div className="stat-box">
            <div className="stat-label">น้ำหนักล่าสุด</div>
            <div className="stat-val">
              {summary.latestWeight != null ? `${summary.latestWeight} kg` : '-'}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">ห่างเป้า ({goals.target_weight_kg})</div>
            <div className="stat-val">
              {summary.latestWeight != null
                ? `${(summary.latestWeight - goals.target_weight_kg).toFixed(1)} kg`
                : '-'}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">แคลอรีเฉลี่ย</div>
            <div className="stat-val">{summary.avgCal} kcal</div>
          </div>
          <div className="stat-box">
            <div className="stat-label">ระยะวิ่งรวม</div>
            <div className="stat-val">{summary.totalDistKm} km</div>
          </div>
        </div>

        <WeightCaloriesChart
          series={chartSeries}
          targetWeight={Number(goals.target_weight_kg)}
          targetCalories={Number(goals.target_calories)}
        />
      </section>

      {/* Personal Goals */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">🎯 เป้าหมายส่วนตัว</h2>
        </div>
        <form onSubmit={handleSaveGoals} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="grid-2">
            <div>
              <label className="field-label">เป้าน้ำหนัก (kg)</label>
              <input
                type="number"
                step="0.1"
                className="input"
                value={goalForm.target_weight_kg}
                onChange={(e) =>
                  setGoalForm({ ...goalForm, target_weight_kg: e.target.value })
                }
              />
            </div>
            <div>
              <label className="field-label">เป้าแคลอรี (kcal/วัน)</label>
              <input
                type="number"
                className="input"
                value={goalForm.target_calories}
                onChange={(e) =>
                  setGoalForm({ ...goalForm, target_calories: e.target.value })
                }
              />
            </div>
            <div>
              <label className="field-label">เป้าโปรตีน (g/วัน)</label>
              <input
                type="number"
                className="input"
                value={goalForm.target_protein_g}
                onChange={(e) =>
                  setGoalForm({ ...goalForm, target_protein_g: e.target.value })
                }
              />
            </div>
            <div>
              <label className="field-label">วันเริ่มงดแอลกอฮอล์</label>
              <input
                type="date"
                className="input"
                value={goalForm.alcohol_free_start_date}
                onChange={(e) =>
                  setGoalForm({ ...goalForm, alcohol_free_start_date: e.target.value })
                }
              />
            </div>
          </div>
          <button type="submit" className="btn btn-soft btn-block">
            💾 บันทึกเป้าหมาย
          </button>
        </form>
      </section>

      {/* my_foods Manager */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">🍱 คลังเมนูประจำ ({myFoods.length})</h2>
        </div>

        <input
          className="input"
          placeholder="ค้นหาเมนูในคลัง..."
          value={foodSearch}
          onChange={(e) => setFoodSearch(e.target.value)}
          style={{ marginBottom: 10 }}
        />

        <div className="meal-list" style={{ marginBottom: 14 }}>
          {filteredFoods.map((f) =>
            editingFoodId === f.id ? (
              <div key={f.id} className="meal-item" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  className="input"
                  value={editFoodForm.food_name}
                  onChange={(e) =>
                    setEditFoodForm({ ...editFoodForm, food_name: e.target.value })
                  }
                />
                <div className="grid-4">
                  <input
                    type="number"
                    className="input"
                    value={editFoodForm.calories}
                    onChange={(e) =>
                      setEditFoodForm({ ...editFoodForm, calories: e.target.value })
                    }
                  />
                  <input
                    type="number"
                    step="0.1"
                    className="input"
                    value={editFoodForm.protein_g}
                    onChange={(e) =>
                      setEditFoodForm({ ...editFoodForm, protein_g: e.target.value })
                    }
                  />
                  <input
                    type="number"
                    step="0.1"
                    className="input"
                    value={editFoodForm.carbs_g}
                    onChange={(e) =>
                      setEditFoodForm({ ...editFoodForm, carbs_g: e.target.value })
                    }
                  />
                  <input
                    type="number"
                    step="0.1"
                    className="input"
                    value={editFoodForm.fat_g}
                    onChange={(e) =>
                      setEditFoodForm({ ...editFoodForm, fat_g: e.target.value })
                    }
                  />
                </div>
                <input
                  className="input"
                  placeholder="หมายเหตุหน่วยบริโภค"
                  value={editFoodForm.serving_note || ''}
                  onChange={(e) =>
                    setEditFoodForm({ ...editFoodForm, serving_note: e.target.value })
                  }
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => handleSaveEditMyFood(f.id)}
                  >
                    บันทึก
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setEditingFoodId(null)}
                  >
                    ยกเลิก
                  </button>
                </div>
              </div>
            ) : (
              <div key={f.id} className="meal-item">
                <div className="meal-top">
                  <div>
                    <div className="meal-name">{f.food_name}</div>
                    <div className="meal-macros">
                      {f.calories} kcal • P {f.protein_g}g • C {f.carbs_g}g • F {f.fat_g}g
                      {f.serving_note ? ` • ${f.serving_note}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setEditingFoodId(f.id);
                        setEditFoodForm(f);
                      }}
                    >
                      แก้
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => handleDeleteMyFood(f.id)}
                    >
                      ลบ
                    </button>
                  </div>
                </div>
              </div>
            )
          )}
        </div>

        <form onSubmit={handleAddMyFood} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="divider" />
          <strong style={{ fontSize: 15 }}>+ เพิ่มเมนูประจำใหม่</strong>
          <input
            className="input"
            placeholder="ชื่อเมนู เช่น อกไก่นุ่ม 7-11"
            value={newFood.food_name}
            onChange={(e) => setNewFood({ ...newFood, food_name: e.target.value })}
            required
          />
          <div className="grid-4">
            <input
              type="number"
              className="input"
              placeholder="kcal"
              value={newFood.calories}
              onChange={(e) => setNewFood({ ...newFood, calories: e.target.value })}
              required
            />
            <input
              type="number"
              step="0.1"
              className="input"
              placeholder="โปรตีน g"
              value={newFood.protein_g}
              onChange={(e) => setNewFood({ ...newFood, protein_g: e.target.value })}
            />
            <input
              type="number"
              step="0.1"
              className="input"
              placeholder="คาร์บ g"
              value={newFood.carbs_g}
              onChange={(e) => setNewFood({ ...newFood, carbs_g: e.target.value })}
            />
            <input
              type="number"
              step="0.1"
              className="input"
              placeholder="ไขมัน g"
              value={newFood.fat_g}
              onChange={(e) => setNewFood({ ...newFood, fat_g: e.target.value })}
            />
          </div>
          <input
            className="input"
            placeholder="หมายเหตุ เช่น 1 ซอง (90g)"
            value={newFood.serving_note}
            onChange={(e) => setNewFood({ ...newFood, serving_note: e.target.value })}
          />
          <button type="submit" className="btn btn-primary btn-block">
            + เพิ่มเข้าคลังเมนู
          </button>
        </form>
      </section>

      {/* Health Checkup PDF */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">📄 ผลตรวจสุขภาพ (PDF)</h2>
          <label className="btn btn-soft btn-sm" style={{ cursor: 'pointer' }}>
            {uploadingPdf ? 'กำลังอัปโหลด...' : '+ อัปโหลด PDF'}
            <input
              type="file"
              accept="application/pdf"
              onChange={handleUploadPdf}
              disabled={uploadingPdf}
              style={{ display: 'none' }}
            />
          </label>
        </div>

        {pdfError ? (
          <div className="alert alert-info">
            ยังเข้าถึง Storage Bucket <code>{STORAGE_BUCKET}</code> ไม่ได้ ({pdfError}) —
            ให้สร้าง Public Bucket ชื่อ <code>{STORAGE_BUCKET}</code> ใน Supabase Storage ก่อนใช้งานส่วนนี้
          </div>
        ) : pdfFiles.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            ยังไม่มีไฟล์ผลตรวจสุขภาพ PDF
          </p>
        ) : (
          <div className="meal-list">
            {pdfFiles.map((file) => (
              <div key={file.name} className="meal-item">
                <div className="meal-top">
                  <div>
                    <div className="meal-name">📑 {file.name}</div>
                    <div className="meal-macros">
                      {file.created_at ? formatThaiDate(file.created_at.slice(0, 10)) : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      onClick={() => handleOpenPdf(file.name)}
                    >
                      เปิดดู
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => handleDeletePdf(file.name)}
                    >
                      ลบ
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
