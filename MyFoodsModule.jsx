import React, { useState, useRef } from 'react';
import { supabase } from './supabaseClient.js';

function extractQty(text) {
  if (!text) return 1;
  const cleaned = String(text).replace(/7-11/g, '');
  const unitMatch = cleaned.match(
    /(\d+(?:\.\d+)?)\s*(?:ลูก|ฟอง|จาน|ชาม|ถ้วย|ขวด|กล่อง|ชิ้น|ไม้|คำ|ทัพพี|ช้อน|ซอง|แก้ว|กระป๋อง|อัน|แผ่น|แท่ง|กรัม|ก\.|g|ml|มล\.|กก\.|kg|x|×)/i
  );
  if (unitMatch) return Number(unitMatch[1]) || 1;
  const anyNum = cleaned.match(/(?:^|\s)(\d+(?:\.\d+)?)(?:\s|$)/);
  if (anyNum) return Number(anyNum[1]) || 1;
  return 1;
}

export default function MyFoodsModule({ myFoods = [], onRefreshShared }) {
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
  const editFoodBaseRef = useRef(null);
  const [saving, setSaving] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 2600);
  };

  const scaleEditFoodByText = (field, nextVal) => {
    const base = editFoodBaseRef.current;
    const prevVal = editFoodForm[field] || '';
    const nextQty = extractQty(nextVal);
    const prevQty = extractQty(prevVal);
    if (base && base.qty > 0 && nextQty > 0 && nextQty !== prevQty) {
      const ratio = nextQty / base.qty;
      setEditFoodForm((prev) => ({
        ...prev,
        [field]: nextVal,
        calories: Math.round(base.calories * ratio),
        protein_g: Number((base.protein_g * ratio).toFixed(1)),
        carbs_g: Number((base.carbs_g * ratio).toFixed(1)),
        fat_g: Number((base.fat_g * ratio).toFixed(1))
      }));
    } else {
      setEditFoodForm((prev) => ({ ...prev, [field]: nextVal }));
    }
  };

  const handleAddMyFood = async (e) => {
    e.preventDefault();
    if (!supabase || !newFood.food_name.trim() || saving) return;
    setSaving(true);
    setErrMsg('');
    try {
      const { error } = await supabase.from('my_foods').insert({
        food_name: newFood.food_name.trim(),
        calories: Math.round(Number(newFood.calories) || 0),
        protein_g: Number(newFood.protein_g) || 0,
        carbs_g: Number(newFood.carbs_g) || 0,
        fat_g: Number(newFood.fat_g) || 0,
        serving_note: newFood.serving_note.trim() || null
      });
      if (error) throw error;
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
    } catch (err) {
      setErrMsg(`เพิ่มเมนูไม่สำเร็จ: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditMyFood = async (id) => {
    if (!supabase || saving) return;
    setSaving(true);
    setErrMsg('');
    try {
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
      if (error) throw error;
      setEditingFoodId(null);
      showToast('อัปเดตเมนูแล้ว');
      onRefreshShared?.();
    } catch (err) {
      setErrMsg(`แก้ไขเมนูไม่สำเร็จ: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteMyFood = async (id) => {
    if (!supabase || saving) return;
    if (!window.confirm('ลบเมนูนี้ออกจากคลังใช่ไหม?')) return;
    setSaving(true);
    try {
      const { error } = await supabase.from('my_foods').delete().eq('id', id);
      if (!error) {
        showToast('ลบเมนูแล้ว');
        onRefreshShared?.();
      }
    } finally {
      setSaving(false);
    }
  };

  const filteredFoods = (Array.isArray(myFoods) ? myFoods : []).filter((f) =>
    String(f?.food_name ?? '').toLowerCase().includes(foodSearch.trim().toLowerCase())
  );

  return (
    <>
      {toastMsg && <div className="alert alert-success">{toastMsg}</div>}
      {errMsg && <div className="alert alert-error">{errMsg}</div>}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">คลังเมนูประจำ</h2>
          <span className="muted">{filteredFoods.length} รายการ</span>
        </div>

        <input
          className="input"
          placeholder="ค้นหาเมนูในคลัง..."
          value={foodSearch}
          onChange={(e) => setFoodSearch(e.target.value)}
          style={{ marginBottom: 10 }}
        />

        <div className="meal-list" style={{ marginBottom: 14 }}>
          {filteredFoods.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              ยังไม่มีเมนูในคลัง
            </p>
          ) : (
            filteredFoods.map((f) =>
              editingFoodId === f.id ? (
                <div
                  key={f.id}
                  className="meal-item"
                  style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                >
                  <input
                    className="input"
                    value={editFoodForm.food_name}
                    onChange={(e) => scaleEditFoodByText('food_name', e.target.value)}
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
                    placeholder="หน่วยบริโภค เช่น 1 ลูก"
                    value={editFoodForm.serving_note || ''}
                    onChange={(e) => scaleEditFoodByText('serving_note', e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleSaveEditMyFood(f.id)}
                      disabled={saving}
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
                          const baseQty =
                            extractQty(f.food_name) !== 1
                              ? extractQty(f.food_name)
                              : extractQty(f.serving_note);
                          editFoodBaseRef.current = {
                            qty: baseQty || 1,
                            calories: Number(f.calories || 0),
                            protein_g: Number(f.protein_g || 0),
                            carbs_g: Number(f.carbs_g || 0),
                            fat_g: Number(f.fat_g || 0)
                          };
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
            )
          )}
        </div>

        <form onSubmit={handleAddMyFood} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="divider" />
          <strong style={{ fontSize: 15 }}>+ เพิ่มเมนูใหม่</strong>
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
            placeholder="หน่วยบริโภค เช่น 1 ซอง"
            value={newFood.serving_note}
            onChange={(e) => setNewFood({ ...newFood, serving_note: e.target.value })}
          />
          <button type="submit" className="btn btn-primary btn-block" disabled={saving}>
            + เพิ่มเข้าคลังเมนู
          </button>
        </form>
      </section>
    </>
  );
}
