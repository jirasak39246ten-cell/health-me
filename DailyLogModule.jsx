import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  supabase,
  isSupabaseConfigured,
  getLocalDateString,
  shiftDateString,
  formatThaiDate
} from './supabaseClient.js';

const MEAL_TYPE_LABELS = {
  breakfast: 'มื้อเช้า',
  lunch: 'มื้อเที่ยง',
  dinner: 'มื้อเย็น',
  snack: 'ของว่าง',
  general: 'ทั่วไป'
};

function calcIfDuration(startStr, endStr) {
  if (!startStr || !endStr) return null;
  const [sh, sm] = startStr.split(':').map(Number);
  const [eh, em] = endStr.split(':').map(Number);
  if (Number.isNaN(sh) || Number.isNaN(eh)) return null;
  let diffMin = eh * 60 + em - (sh * 60 + sm);
  if (diffMin <= 0) diffMin += 24 * 60;
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  return `${h} ชม.${m > 0 ? ` ${m} นาที` : ''}`;
}

export default function DailyLogModule({ goals, myFoods, onRefreshShared }) {
  const today = getLocalDateString();
  const [logDate, setLogDate] = useState(today);

  // Meals & Health Log state
  const [meals, setMeals] = useState([]);
  const [loadingDay, setLoadingDay] = useState(false);

  // AI Parser state
  const [foodText, setFoodText] = useState('');
  const [mealType, setMealType] = useState('general');
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [draftItems, setDraftItems] = useState([]);

  // Manual fallback / direct entry state
  const [manualOpen, setManualOpen] = useState(false);
  const [manualForm, setManualForm] = useState({
    food_name: '',
    calories: '',
    protein_g: '',
    carbs_g: '',
    fat_g: ''
  });

  // Inline edit existing meal
  const [editingMealId, setEditingMealId] = useState(null);
  const [editMealForm, setEditMealForm] = useState({});

  // Health log form
  const [healthForm, setHealthForm] = useState({
    weight_morning_kg: '',
    weight_evening_kg: '',
    fasting_start: '',
    fasting_end: '',
    water_liters: '2.0',
    alcohol_free: true,
    note: ''
  });
  const [savingHealth, setSavingHealth] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const showToast = (msg) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(''), 3200);
  };

  const fetchDayData = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) return;
    setLoadingDay(true);
    try {
      const [{ data: mealsData, error: mealsErr }, { data: logData, error: logErr }] =
        await Promise.all([
          supabase
            .from('meals')
            .select('*')
            .eq('log_date', logDate)
            .order('created_at', { ascending: true }),
          supabase.from('health_logs').select('*').eq('log_date', logDate).maybeSingle()
        ]);

      if (mealsErr) throw mealsErr;
      if (logErr) throw logErr;

      setMeals(mealsData || []);
      if (logData) {
        setHealthForm({
          weight_morning_kg: logData.weight_morning_kg ?? '',
          weight_evening_kg: logData.weight_evening_kg ?? '',
          fasting_start: logData.fasting_start ? logData.fasting_start.slice(0, 5) : '',
          fasting_end: logData.fasting_end ? logData.fasting_end.slice(0, 5) : '',
          water_liters: logData.water_liters ?? '2.0',
          alcohol_free: logData.alcohol_free ?? true,
          note: logData.note ?? ''
        });
      } else {
        setHealthForm({
          weight_morning_kg: '',
          weight_evening_kg: '',
          fasting_start: '',
          fasting_end: '',
          water_liters: '2.0',
          alcohol_free: true,
          note: ''
        });
      }
    } catch (err) {
      setParseError(`โหลดข้อมูลไม่สำเร็จ: ${err.message}`);
    } finally {
      setLoadingDay(false);
    }
  }, [logDate]);

  useEffect(() => {
    fetchDayData();

    if (!isSupabaseConfigured || !supabase) return undefined;
    const channel = supabase
      .channel(`daily-${logDate}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'meals', filter: `log_date=eq.${logDate}` },
        () => fetchDayData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'health_logs', filter: `log_date=eq.${logDate}` },
        () => fetchDayData()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchDayData, logDate]);

  // Totals
  const totals = useMemo(() => {
    return meals.reduce(
      (acc, m) => ({
        calories: acc.calories + Number(m.calories || 0),
        protein: acc.protein + Number(m.protein_g || 0),
        carbs: acc.carbs + Number(m.carbs_g || 0),
        fat: acc.fat + Number(m.fat_g || 0)
      }),
      { calories: 0, protein: 0, carbs: 0, fat: 0 }
    );
  }, [meals]);

  const calPct = Math.min(100, Math.round((totals.calories / (goals.target_calories || 1800)) * 100));
  const proPct = Math.min(100, Math.round((totals.protein / (goals.target_protein_g || 120)) * 100));
  const calBarClass =
    totals.calories > (goals.target_calories || 1800) + 100
      ? 'over'
      : totals.calories >= (goals.target_calories || 1800) * 0.9
        ? 'warn'
        : '';

  // AI Parse
  const handleParseFood = async (e) => {
    e.preventDefault();
    if (!foodText.trim()) return;
    setParsing(true);
    setParseError('');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 16000);

    try {
      const res = await fetch('/api/parse-food', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: foodText.trim(), myFoods }),
        signal: controller.signal
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'AI ตอบกลับผิดพลาด');
      }
      if (!Array.isArray(data.items) || data.items.length === 0) {
        throw new Error('ไม่พบรายการอาหาร ลองกรอกเองด้านล่าง');
      }
      setDraftItems(
        data.items.map((item, idx) => ({
          _key: `${Date.now()}-${idx}`,
          food_name: item.food_name || 'อาหาร',
          calories: Number(item.calories || 0),
          protein_g: Number(item.protein_g || 0),
          carbs_g: Number(item.carbs_g || 0),
          fat_g: Number(item.fat_g || 0)
        }))
      );
    } catch (err) {
      const msg =
        err.name === 'AbortError'
          ? 'AI ตอบช้าเกินไป สลับเป็นโหมดกรอกเองให้แล้วครับ'
          : `ใช้ AI ไม่ได้ (${err.message}) — สลับเป็นโหมดกรอกเองให้แล้วครับ`;
      setParseError(msg);
      setManualOpen(true);
      setManualForm((prev) => ({ ...prev, food_name: foodText.trim() }));
    } finally {
      clearTimeout(timeoutId);
      setParsing(false);
    }
  };

  const handleSaveDrafts = async () => {
    if (!supabase || draftItems.length === 0) return;
    const rows = draftItems.map((item) => ({
      log_date: logDate,
      meal_type: mealType,
      raw_text: foodText.trim(),
      food_name: item.food_name.trim() || 'อาหาร',
      calories: Math.round(Number(item.calories) || 0),
      protein_g: Number(item.protein_g) || 0,
      carbs_g: Number(item.carbs_g) || 0,
      fat_g: Number(item.fat_g) || 0,
      is_edited: false
    }));

    const { error } = await supabase.from('meals').insert(rows);
    if (error) {
      setParseError(`บันทึกไม่สำเร็จ: ${error.message}`);
      return;
    }
    setDraftItems([]);
    setFoodText('');
    showToast(`บันทึก ${rows.length} รายการเรียบร้อย`);
    fetchDayData();
  };

  const handleManualAdd = async (e) => {
    e.preventDefault();
    if (!supabase || !manualForm.food_name.trim()) return;
    const { error } = await supabase.from('meals').insert({
      log_date: logDate,
      meal_type: mealType,
      raw_text: manualForm.food_name.trim(),
      food_name: manualForm.food_name.trim(),
      calories: Math.round(Number(manualForm.calories) || 0),
      protein_g: Number(manualForm.protein_g) || 0,
      carbs_g: Number(manualForm.carbs_g) || 0,
      fat_g: Number(manualForm.fat_g) || 0,
      is_edited: true
    });
    if (error) {
      setParseError(`เพิ่มรายการไม่สำเร็จ: ${error.message}`);
      return;
    }
    setManualForm({ food_name: '', calories: '', protein_g: '', carbs_g: '', fat_g: '' });
    setManualOpen(false);
    setParseError('');
    showToast('เพิ่มมื้ออาหารแล้ว');
    fetchDayData();
  };

  const handleQuickAdd = async (food) => {
    if (!supabase) return;
    const { error } = await supabase.from('meals').insert({
      log_date: logDate,
      meal_type: mealType,
      raw_text: food.food_name,
      food_name: food.food_name,
      calories: food.calories,
      protein_g: food.protein_g,
      carbs_g: food.carbs_g,
      fat_g: food.fat_g,
      is_edited: false
    });
    if (error) {
      setParseError(`Quick Add ไม่สำเร็จ: ${error.message}`);
      return;
    }
    showToast(`เพิ่ม "${food.food_name}" แล้ว`);
    fetchDayData();
  };

  const handleSaveEditMeal = async (mealId) => {
    if (!supabase) return;
    const { error } = await supabase
      .from('meals')
      .update({
        food_name: editMealForm.food_name.trim(),
        calories: Math.round(Number(editMealForm.calories) || 0),
        protein_g: Number(editMealForm.protein_g) || 0,
        carbs_g: Number(editMealForm.carbs_g) || 0,
        fat_g: Number(editMealForm.fat_g) || 0,
        is_edited: true
      })
      .eq('id', mealId);

    if (error) {
      setParseError(`แก้ไขไม่สำเร็จ: ${error.message}`);
      return;
    }
    setEditingMealId(null);
    showToast('อัปเดตตัวเลขแล้ว');
    fetchDayData();
  };

  const handleDeleteMeal = async (mealId) => {
    if (!supabase) return;
    const { error } = await supabase.from('meals').delete().eq('id', mealId);
    if (!error) {
      showToast('ลบรายการแล้ว');
      fetchDayData();
    }
  };

  const handleSaveToMyFoods = async (meal) => {
    if (!supabase) return;
    const { error } = await supabase.from('my_foods').upsert(
      {
        food_name: meal.food_name.trim(),
        calories: Math.round(Number(meal.calories) || 0),
        protein_g: Number(meal.protein_g) || 0,
        carbs_g: Number(meal.carbs_g) || 0,
        fat_g: Number(meal.fat_g) || 0,
        serving_note: 'บันทึกจากมื้ออาหาร'
      },
      { onConflict: 'food_name' }
    );
    if (error) {
      setParseError(`บันทึกลงคลังไม่สำเร็จ: ${error.message}`);
      return;
    }
    showToast(`จำ "${meal.food_name}" ไว้ในคลังแล้ว`);
    onRefreshShared?.();
  };

  const handleSaveHealthLog = async (e) => {
    e.preventDefault();
    if (!supabase) return;
    setSavingHealth(true);
    try {
      const payload = {
        log_date: logDate,
        weight_morning_kg:
          healthForm.weight_morning_kg === '' ? null : Number(healthForm.weight_morning_kg),
        weight_evening_kg:
          healthForm.weight_evening_kg === '' ? null : Number(healthForm.weight_evening_kg),
        fasting_start: healthForm.fasting_start || null,
        fasting_end: healthForm.fasting_end || null,
        water_liters: healthForm.water_liters === '' ? null : Number(healthForm.water_liters),
        alcohol_free: Boolean(healthForm.alcohol_free),
        note: healthForm.note || null
      };

      const { error } = await supabase
        .from('health_logs')
        .upsert(payload, { onConflict: 'log_date' });
      if (error) throw error;
      showToast('บันทึกน้ำหนัก & IF เรียบร้อย');
    } catch (err) {
      setParseError(`บันทึก health_logs ไม่สำเร็จ: ${err.message}`);
    } finally {
      setSavingHealth(false);
    }
  };

  const ifDuration = calcIfDuration(healthForm.fasting_start, healthForm.fasting_end);

  return (
    <>
      {statusMsg && <div className="alert alert-success">{statusMsg}</div>}

      {/* Date Navigation */}
      <section className="card">
        <div className="date-bar">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setLogDate(shiftDateString(logDate, -1))}
            aria-label="วันก่อนหน้า"
          >
            ◀
          </button>
          <div className="date-center">
            <input
              type="date"
              className="input date-input"
              value={logDate}
              onChange={(e) => e.target.value && setLogDate(e.target.value)}
            />
            {logDate !== today && (
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={() => setLogDate(today)}
              >
                วันนี้
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setLogDate(shiftDateString(logDate, 1))}
            aria-label="วันถัดไป"
          >
            ▶
          </button>
        </div>
        <div className="muted" style={{ textAlign: 'center', marginTop: 6 }}>
          {formatThaiDate(logDate)} {logDate === today ? '(วันนี้)' : ''}
        </div>
      </section>

      {/* Progress Summary */}
      <section className="card">
        <div className="progress-group">
          <div>
            <div className="progress-header">
              <span className="progress-label">🔥 แคลอรีรวม</span>
              <span className="progress-value">
                {totals.calories.toLocaleString()} / {goals.target_calories.toLocaleString()} kcal
              </span>
            </div>
            <div className="progress-track">
              <div
                className={`progress-fill ${calBarClass}`}
                style={{ width: `${calPct}%` }}
              />
            </div>
          </div>

          <div>
            <div className="progress-header">
              <span className="progress-label">🥩 โปรตีนรวม</span>
              <span className="progress-value">
                {totals.protein.toFixed(1)} / {goals.target_protein_g} g
              </span>
            </div>
            <div className="progress-track">
              <div className="progress-fill blue" style={{ width: `${proPct}%` }} />
            </div>
          </div>
        </div>

        <div className="macro-pills">
          <span className="pill">
            เหลืออีก {Math.max(0, goals.target_calories - totals.calories)} kcal
          </span>
          <span className="pill">คาร์บ {totals.carbs.toFixed(1)} g</span>
          <span className="pill">ไขมัน {totals.fat.toFixed(1)} g</span>
        </div>
      </section>

      {/* Quick Add from my_foods */}
      {myFoods.length > 0 && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">⚡ Quick Add (คลังเมนูประจำ)</h2>
            <span className="muted">แตะ 1 ครั้งเพื่อเพิ่ม</span>
          </div>
          <div className="chip-scroll">
            {myFoods.map((food) => (
              <button
                key={food.id}
                type="button"
                className="quick-chip"
                onClick={() => handleQuickAdd(food)}
              >
                <span>+ {food.food_name}</span>
                <span className="quick-chip-kcal">{food.calories} kcal</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* AI Food Parser + Manual Fallback */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">🤖 บันทึกมื้ออาหาร (AI 10 วินาที)</h2>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setManualOpen((v) => !v)}
          >
            {manualOpen ? 'ปิดกรอกเอง' : 'กรอกเลขเอง'}
          </button>
        </div>

        <form onSubmit={handleParseFood} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="grid-2">
            <div>
              <label className="field-label">มื้ออาหาร</label>
              <select
                className="select"
                value={mealType}
                onChange={(e) => setMealType(e.target.value)}
              >
                {Object.entries(MEAL_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="field-label">พิมพ์สิ่งที่กิน (เช่น กะเพราหมูสับไข่ดาว, ไข่ต้ม 2 ฟอง)</label>
            <textarea
              className="textarea"
              placeholder="พิมพ์รายการอาหาร..."
              value={foodText}
              onChange={(e) => setFoodText(e.target.value)}
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={parsing || !foodText.trim()}
          >
            {parsing ? 'กำลังให้ AI คำนวณ...' : '✨ คำนวณแคลอรีด้วย AI'}
          </button>
        </form>

        {parseError && (
          <div className="alert alert-warn" style={{ marginTop: 10 }}>
            {parseError}
          </div>
        )}

        {/* AI Draft Preview with Inline Edit */}
        {draftItems.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div className="divider" />
            <div className="card-header">
              <strong style={{ fontSize: 15 }}>ตรวจสอบ / แก้ไขก่อนบันทึก</strong>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDraftItems([])}
              >
                ยกเลิก
              </button>
            </div>
            <div className="meal-list">
              {draftItems.map((item, idx) => (
                <div key={item._key} className="meal-item">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <input
                      className="input"
                      value={item.food_name}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftItems((prev) =>
                          prev.map((d, i) => (i === idx ? { ...d, food_name: val } : d))
                        );
                      }}
                    />
                    <div className="grid-4">
                      <div>
                        <label className="field-label">kcal</label>
                        <input
                          type="number"
                          className="input"
                          value={item.calories}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraftItems((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, calories: val } : d))
                            );
                          }}
                        />
                      </div>
                      <div>
                        <label className="field-label">โปรตีน (g)</label>
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={item.protein_g}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraftItems((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, protein_g: val } : d))
                            );
                          }}
                        />
                      </div>
                      <div>
                        <label className="field-label">คาร์บ (g)</label>
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={item.carbs_g}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraftItems((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, carbs_g: val } : d))
                            );
                          }}
                        />
                      </div>
                      <div>
                        <label className="field-label">ไขมัน (g)</label>
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={item.fat_g}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDraftItems((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, fat_g: val } : d))
                            );
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-primary btn-block"
              style={{ marginTop: 10 }}
              onClick={handleSaveDrafts}
            >
              ✅ บันทึกลงมื้ออาหารวันนี้
            </button>
          </div>
        )}

        {/* Manual Fallback Form */}
        {manualOpen && (
          <form onSubmit={handleManualAdd} style={{ marginTop: 14 }}>
            <div className="divider" />
            <div style={{ fontWeight: 700, marginBottom: 8 }}>กรอกข้อมูลอาหารด้วยตัวเอง</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input
                className="input"
                placeholder="ชื่ออาหาร เช่น อกไก่ย่าง 1 ชิ้น"
                value={manualForm.food_name}
                onChange={(e) => setManualForm({ ...manualForm, food_name: e.target.value })}
                required
              />
              <div className="grid-4">
                <input
                  type="number"
                  className="input"
                  placeholder="kcal"
                  value={manualForm.calories}
                  onChange={(e) => setManualForm({ ...manualForm, calories: e.target.value })}
                  required
                />
                <input
                  type="number"
                  step="0.1"
                  className="input"
                  placeholder="โปรตีน g"
                  value={manualForm.protein_g}
                  onChange={(e) => setManualForm({ ...manualForm, protein_g: e.target.value })}
                />
                <input
                  type="number"
                  step="0.1"
                  className="input"
                  placeholder="คาร์บ g"
                  value={manualForm.carbs_g}
                  onChange={(e) => setManualForm({ ...manualForm, carbs_g: e.target.value })}
                />
                <input
                  type="number"
                  step="0.1"
                  className="input"
                  placeholder="ไขมัน g"
                  value={manualForm.fat_g}
                  onChange={(e) => setManualForm({ ...manualForm, fat_g: e.target.value })}
                />
              </div>
              <button type="submit" className="btn btn-soft btn-block">
                + เพิ่มรายการนี้
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Today's Meal List */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">🥗 รายการอาหารวันนี้ ({meals.length})</h2>
          {loadingDay && <span className="muted">กำลังโหลด...</span>}
        </div>

        {meals.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            ยังไม่มีรายการอาหารสำหรับวันนี้ กด Quick Add หรือพิมพ์ให้ AI ช่วยคำนวณได้เลย
          </p>
        ) : (
          <div className="meal-list">
            {meals.map((meal) => {
              const isEditing = editingMealId === meal.id;
              return (
                <div key={meal.id} className="meal-item">
                  {isEditing ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <input
                        className="input"
                        value={editMealForm.food_name}
                        onChange={(e) =>
                          setEditMealForm({ ...editMealForm, food_name: e.target.value })
                        }
                      />
                      <div className="grid-4">
                        <input
                          type="number"
                          className="input"
                          value={editMealForm.calories}
                          onChange={(e) =>
                            setEditMealForm({ ...editMealForm, calories: e.target.value })
                          }
                        />
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={editMealForm.protein_g}
                          onChange={(e) =>
                            setEditMealForm({ ...editMealForm, protein_g: e.target.value })
                          }
                        />
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={editMealForm.carbs_g}
                          onChange={(e) =>
                            setEditMealForm({ ...editMealForm, carbs_g: e.target.value })
                          }
                        />
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={editMealForm.fat_g}
                          onChange={(e) =>
                            setEditMealForm({ ...editMealForm, fat_g: e.target.value })
                          }
                        />
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => handleSaveEditMeal(meal.id)}
                        >
                          บันทึก
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setEditingMealId(null)}
                        >
                          ยกเลิก
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="meal-top">
                        <div>
                          <div className="meal-name">
                            {meal.food_name}{' '}
                            {meal.is_edited && (
                              <span className="pill" style={{ fontSize: 11, padding: '2px 7px' }}>
                                แก้ไขแล้ว
                              </span>
                            )}
                          </div>
                          <div className="meal-macros">
                            {MEAL_TYPE_LABELS[meal.meal_type] || 'ทั่วไป'} • โปรตีน{' '}
                            {meal.protein_g}g • คาร์บ {meal.carbs_g}g • ไขมัน {meal.fat_g}g
                          </div>
                        </div>
                        <strong style={{ whiteSpace: 'nowrap', color: 'var(--primary)' }}>
                          {meal.calories} kcal
                        </strong>
                      </div>
                      <div className="meal-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            setEditingMealId(meal.id);
                            setEditMealForm({
                              food_name: meal.food_name,
                              calories: meal.calories,
                              protein_g: meal.protein_g,
                              carbs_g: meal.carbs_g,
                              fat_g: meal.fat_g
                            });
                          }}
                        >
                          ✏️ แก้ไข
                        </button>
                        <button
                          type="button"
                          className="btn btn-soft btn-sm"
                          onClick={() => handleSaveToMyFoods(meal)}
                        >
                          ⭐ จำเมนูนี้ไว้ในคลัง
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => handleDeleteMeal(meal.id)}
                        >
                          ลบ
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Weight, IF & Water */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">⚖️ น้ำหนัก & ช่วงเวลา IF</h2>
          {ifDuration && <span className="pill green">IF {ifDuration}</span>}
        </div>

        <form onSubmit={handleSaveHealthLog} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="grid-2">
            <div>
              <label className="field-label">น้ำหนักเช้า (kg)</label>
              <input
                type="number"
                step="0.05"
                className="input"
                placeholder="เช่น 93.4"
                value={healthForm.weight_morning_kg}
                onChange={(e) =>
                  setHealthForm({ ...healthForm, weight_morning_kg: e.target.value })
                }
              />
            </div>
            <div>
              <label className="field-label">น้ำหนักเย็น (kg)</label>
              <input
                type="number"
                step="0.05"
                className="input"
                placeholder="เช่น 94.1"
                value={healthForm.weight_evening_kg}
                onChange={(e) =>
                  setHealthForm({ ...healthForm, weight_evening_kg: e.target.value })
                }
              />
            </div>
          </div>

          <div className="grid-2">
            <div>
              <label className="field-label">เริ่มอด (Fasting Start)</label>
              <input
                type="time"
                className="input"
                value={healthForm.fasting_start}
                onChange={(e) =>
                  setHealthForm({ ...healthForm, fasting_start: e.target.value })
                }
              />
            </div>
            <div>
              <label className="field-label">มื้อแรก (Fasting End)</label>
              <input
                type="time"
                className="input"
                value={healthForm.fasting_end}
                onChange={(e) =>
                  setHealthForm({ ...healthForm, fasting_end: e.target.value })
                }
              />
            </div>
          </div>

          <div className="grid-2" style={{ alignItems: 'end' }}>
            <div>
              <label className="field-label">น้ำดื่ม (ลิตร)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setHealthForm((f) => ({
                      ...f,
                      water_liters: Math.max(0, (Number(f.water_liters) || 0) - 0.5).toFixed(1)
                    }))
                  }
                >
                  -0.5
                </button>
                <input
                  type="number"
                  step="0.1"
                  className="input"
                  value={healthForm.water_liters}
                  onChange={(e) =>
                    setHealthForm({ ...healthForm, water_liters: e.target.value })
                  }
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setHealthForm((f) => ({
                      ...f,
                      water_liters: ((Number(f.water_liters) || 0) + 0.5).toFixed(1)
                    }))
                  }
                >
                  +0.5
                </button>
              </div>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                minHeight: 44,
                padding: '0 10px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--border)',
                cursor: 'pointer'
              }}
            >
              <input
                type="checkbox"
                checked={healthForm.alcohol_free}
                onChange={(e) =>
                  setHealthForm({ ...healthForm, alcohol_free: e.target.checked })
                }
              />
              <span style={{ fontWeight: 600 }}>งดแอลกอฮอล์วันนี้</span>
            </label>
          </div>

          <div>
            <label className="field-label">โน้ตเพิ่มเติม</label>
            <input
              className="input"
              placeholder="เช่น หลับดี ไม่หิวดึก"
              value={healthForm.note}
              onChange={(e) => setHealthForm({ ...healthForm, note: e.target.value })}
            />
          </div>

          <button type="submit" className="btn btn-primary btn-block" disabled={savingHealth}>
            {savingHealth ? 'กำลังบันทึก...' : '💾 บันทึกน้ำหนัก & IF'}
          </button>
        </form>
      </section>
    </>
  );
}
