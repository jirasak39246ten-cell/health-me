import React, { useRef, useState } from 'react';
import { answerQuestion, buildFactsForAI } from './engine.js';

function Bar({ label, value, target, unit }) {
  const pct = target > 0 ? Math.min(100, Math.round((value / target) * 100)) : 0;
  const over = target > 0 && value > target;
  return (
    <div className="coach-bar">
      <div className="coach-bar__head">
        <span>{label}</span>
        <span>
          {Math.round(value)} / {Math.round(target)} {unit}
        </span>
      </div>
      <div
        className="coach-bar__track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(target)}
        aria-valuenow={Math.round(value)}
      >
        <div
          className={`coach-bar__fill${over ? ' is-over' : ''}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export default function CoachPanel({ ctx, loading, error, onReload, onAddFood, onOpenProfile }) {
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [needAi, setNeedAi] = useState(false);
  const aiBusyRef = useRef(false);

  if (error) {
    return (
      <section className="card" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onReload}>
          ลองอีกครั้ง
        </button>
      </section>
    );
  }
  if (!ctx.profileOk) {
    return (
      <section className="card">
        <p className="muted">กรอกข้อมูลร่างกายให้ครบเพื่อเปิดใช้โค้ชอัจฉริยะ</p>
        {onOpenProfile && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenProfile}>
            ไปหน้าข้อมูลร่างกาย
          </button>
        )}
      </section>
    );
  }

  const { targets: t, today: d } = ctx;

  const ask = () => {
    const text = q.trim().slice(0, 200);
    if (!text) return;
    const res = answerQuestion(text, ctx);
    setAnswer(res.text);
    setNeedAi(!res.handled);
    if (!res.handled) {
      setAnswer('คำถามนี้ต้องให้ AI ช่วยวิเคราะห์จากตัวเลขของคุณ กดปุ่มถาม AI ด้านล่างได้เลย');
    }
  };

  const askAI = async () => {
    if (aiBusyRef.current) return;
    aiBusyRef.current = true;
    setAiBusy(true);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch('/api/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ question: q.trim().slice(0, 200), facts: buildFactsForAI(ctx) })
      });
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      setAnswer(String(data?.answer ?? '').slice(0, 800) || 'ไม่ได้รับคำตอบ ลองถามใหม่');
      setNeedAi(false);
    } catch (e) {
      setAnswer(
        e?.name === 'AbortError' ? 'AI ตอบช้าเกินไป ลองอีกครั้ง' : 'ตอนนี้ถาม AI ไม่ได้ ลองใหม่ภายหลัง'
      );
    } finally {
      clearTimeout(timer);
      aiBusyRef.current = false;
      setAiBusy(false);
    }
  };

  return (
    <>
      <section className="card" aria-busy={loading}>
        <div className="card-header">
          <h2 className="card-title">โค้ชวันนี้</h2>
          <span className="muted" style={{ fontSize: 13 }}>
            {d.remainingKcal >= 0
              ? `เหลือ ${d.remainingKcal} kcal`
              : `เกิน ${Math.abs(d.remainingKcal)} kcal`}
          </span>
        </div>

        <Bar label="แคลอรี่" value={d.calories} target={d.budget} unit="kcal" />
        <Bar label="โปรตีน" value={d.protein} target={t.protein_g} unit="g" />
        <Bar label="คาร์บ" value={d.carbs} target={t.carbs_g} unit="g" />
        <Bar label="ไขมัน" value={d.fat} target={t.fat_g} unit="g" />

        {d.exerciseCredit > 0 && (
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            รวมเครดิตออกกำลังกาย +{d.exerciseCredit} kcal
          </div>
        )}

        {t.warnings.map((w) => (
          <div
            key={w.id}
            className={`alert ${w.severity === 'danger' ? 'alert-error' : 'alert-warn'}`}
            style={{ marginTop: 10 }}
          >
            {w.text}
          </div>
        ))}
      </section>

      {/* Local + AI Q&A */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">ถามโค้ช</h2>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
          style={{ display: 'flex', gap: 8 }}
        >
          <input
            type="text"
            className="input"
            value={q}
            maxLength={200}
            onChange={(e) => setQ(e.target.value)}
            placeholder="เช่น วันนี้เหลือกี่แคล, กินอะไรดี, ถึงเป้าเมื่อไหร่"
          />
          <button type="submit" className="btn btn-primary btn-sm">
            ถาม
          </button>
        </form>
        {answer && (
          <div className="alert alert-info" style={{ marginTop: 10 }}>
            {answer}
          </div>
        )}
        {needAi && (
          <button
            type="button"
            className="btn btn-soft btn-block"
            style={{ marginTop: 8 }}
            disabled={aiBusy}
            onClick={askAI}
          >
            {aiBusy ? 'กำลังถาม AI...' : '✨ ถาม AI จากข้อมูลจริง'}
          </button>
        )}
      </section>

      {ctx.suggestions.items.length > 0 && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">แนะนำเติมโปรตีน</h2>
          </div>
          <div className="meal-list">
            {ctx.suggestions.items.map((s, i) => (
              <div key={i} className="meal-item">
                <div className="meal-top">
                  <div>
                    <div className="meal-name">
                      {s.foods.map((f) => f.food_name).join(' + ')}
                    </div>
                    <div className="meal-macros">{s.reason}</div>
                  </div>
                  {onAddFood && (
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      onClick={() => s.foods.forEach((f) => onAddFood(f))}
                    >
                      + เพิ่ม
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {ctx.patterns.length > 0 && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">ข้อสังเกต 14 วัน</h2>
          </div>
          <div className="meal-list">
            {ctx.patterns.map((p) => (
              <div
                key={p.id}
                className={`alert ${
                  p.severity === 'danger'
                    ? 'alert-error'
                    : p.severity === 'warn'
                      ? 'alert-warn'
                      : p.severity === 'good'
                        ? 'alert-success'
                        : 'alert-info'
                }`}
              >
                <strong>{p.title}</strong>
                <div>{p.detail}</div>
                {p.action && <div style={{ fontSize: 13, marginTop: 2 }}>{p.action}</div>}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="muted" style={{ fontSize: 12, textAlign: 'center' }}>
        ข้อมูลเพื่อประกอบการตัดสินใจ ไม่ใช่คำแนะนำทางการแพทย์
      </div>
    </>
  );
}
