import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  supabase,
  isSupabaseConfigured,
  getLocalDateString,
  formatThaiDate
} from './supabaseClient.js';

const MAX_TCX_BYTES = 15 * 1024 * 1024; // 15 MB

function getAgeBasedHrMax() {
  try {
    const saved = localStorage.getItem('healthme_body_profile');
    if (saved) {
      const age = Number(JSON.parse(saved)?.age);
      if (age >= 15 && age <= 90) return 220 - age;
    }
  } catch {
    // ignore
  }
  return 185;
}

function getAgeBasedHrLimit() {
  return Math.round(getAgeBasedHrMax() * 0.8);
}

/**
 * Find all elements matching XML localName (ignores namespace prefixes like ns3:AvgRunCadence).
 */
function getElementsByLocalName(root, localName) {
  return Array.from(root.getElementsByTagName('*')).filter(
    (el) => el.localName === localName
  );
}

function getFirstTextByLocalName(root, localName) {
  const el = getElementsByLocalName(root, localName)[0];
  return el ? el.textContent.trim() : null;
}

/**
 * Parse Garmin/Amazfit/Zepp .tcx XML using browser DOMParser.
 */
function parseTcxXml(xmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'text/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('ไฟล์ .tcx ไม่ถูกต้องหรืออ่าน XML ไม่ได้');
  }

  const activityEl = getElementsByLocalName(doc, 'Activity')[0];
  const activityType = activityEl?.getAttribute('Sport') || 'Running';

  const idText = getFirstTextByLocalName(doc, 'Id');
  const notesText = getFirstTextByLocalName(doc, 'Notes') || '';
  const laps = getElementsByLocalName(doc, 'Lap');
  const lapStart = laps[0]?.getAttribute('StartTime');
  const isoSource = lapStart || idText;

  let workoutDate = getLocalDateString();
  if (isoSource) {
    // Handle Thai Buddhist Era year exported by Zepp on Thai iOS (e.g., 2569 -> 2026)
    const normalizedIso = isoSource.replace(/^(\d{4})-/, (_, yStr) => {
      const yNum = Number(yStr);
      return `${yNum > 2400 ? yNum - 543 : yNum}-`;
    });
    const parsedDate = new Date(normalizedIso);
    if (!Number.isNaN(parsedDate.getTime())) {
      workoutDate = getLocalDateString(parsedDate);
    }
  }

  let totalTime = 0;
  let totalDistance = 0;
  let totalCalories = 0;
  const lapAvgHrs = [];
  const lapMaxHrs = [];
  const lapCadences = [];

  if (laps.length > 0) {
    laps.forEach((lap) => {
      const t = Number(getFirstTextByLocalName(lap, 'TotalTimeSeconds') || 0);
      const d = Number(getFirstTextByLocalName(lap, 'DistanceMeters') || 0);
      const c = Number(getFirstTextByLocalName(lap, 'Calories') || 0);
      totalTime += t;
      totalDistance += d;
      totalCalories += c;

      const avgHrEl = getElementsByLocalName(lap, 'AverageHeartRateBpm')[0];
      const avgHrVal = avgHrEl ? Number(getFirstTextByLocalName(avgHrEl, 'Value') || 0) : 0;
      if (avgHrVal > 0) lapAvgHrs.push(avgHrVal);

      const maxHrEl = getElementsByLocalName(lap, 'MaximumHeartRateBpm')[0];
      const maxHrVal = maxHrEl ? Number(getFirstTextByLocalName(maxHrEl, 'Value') || 0) : 0;
      if (maxHrVal > 0) lapMaxHrs.push(maxHrVal);

      const cadVal = Number(
        getFirstTextByLocalName(lap, 'AvgRunCadence') ||
          getFirstTextByLocalName(lap, 'Cadence') ||
          0
      );
      if (cadVal > 0) lapCadences.push(cadVal);
    });
  } else {
    totalTime = Number(getFirstTextByLocalName(doc, 'TotalTimeSeconds') || 0);
    totalDistance = Number(getFirstTextByLocalName(doc, 'DistanceMeters') || 0);
    totalCalories = Number(getFirstTextByLocalName(doc, 'Calories') || 0);
  }

  // Fallback to Trackpoint HR/Cadence if lap summaries are missing
  if (lapAvgHrs.length === 0) {
    const hrValues = getElementsByLocalName(doc, 'HeartRateBpm')
      .map((el) => Number(getFirstTextByLocalName(el, 'Value') || 0))
      .filter((v) => v > 0);
    if (hrValues.length > 0) {
      const sum = hrValues.reduce((a, b) => a + b, 0);
      lapAvgHrs.push(Math.round(sum / hrValues.length));
      lapMaxHrs.push(Math.max(...hrValues));
    }
  }

  const avgHr =
    lapAvgHrs.length > 0
      ? Math.round(lapAvgHrs.reduce((a, b) => a + b, 0) / lapAvgHrs.length)
      : null;
  const maxHr = lapMaxHrs.length > 0 ? Math.max(...lapMaxHrs) : null;
  const avgCadence =
    lapCadences.length > 0
      ? Math.round(lapCadences.reduce((a, b) => a + b, 0) / lapCadences.length)
      : null;

  // Compute Heart Rate Zone 1-5 breakdown from Trackpoint HeartRateBpm values
  const hrMax = getAgeBasedHrMax();
  const trackHrValues = getElementsByLocalName(doc, 'HeartRateBpm')
    .map((el) => Number(getFirstTextByLocalName(el, 'Value') || 0))
    .filter((v) => v > 40 && v < 230);

  let hrZones = null;
  if (trackHrValues.length >= 10) {
    const counts = [0, 0, 0, 0, 0];
    trackHrValues.forEach((hr) => {
      const pct = hr / hrMax;
      if (pct < 0.6) counts[0] += 1;
      else if (pct < 0.7) counts[1] += 1;
      else if (pct < 0.8) counts[2] += 1;
      else if (pct < 0.9) counts[3] += 1;
      else counts[4] += 1;
    });
    const total = trackHrValues.length;
    hrZones = [
      { z: 'Z1', pct: Math.round((counts[0] / total) * 100), color: '#94a3b8' },
      { z: 'Z2', pct: Math.round((counts[1] / total) * 100), color: '#14b8a6' },
      { z: 'Z3', pct: Math.round((counts[2] / total) * 100), color: '#22c55e' },
      { z: 'Z4', pct: Math.round((counts[3] / total) * 100), color: '#f59e0b' },
      { z: 'Z5', pct: Math.round((counts[4] / total) * 100), color: '#ef4444' }
    ];
  }

  return {
    workout_date: workoutDate,
    activity_type: activityType,
    duration_sec: Math.round(totalTime),
    distance_m: Number(totalDistance.toFixed(2)),
    avg_hr: avgHr,
    max_hr: maxHr,
    avg_cadence: avgCadence,
    calories_burned: Math.round(totalCalories),
    note: notesText,
    hrZones
  };
}

function formatDuration(sec) {
  if (!sec) return '-';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} ชม. ${m} นาที`;
  return `${m}:${String(s).padStart(2, '0')} นาที`;
}

function formatPace(durationSec, distanceM) {
  if (!durationSec || !distanceM || distanceM < 100) return '-';
  const secPerKm = durationSec / (distanceM / 1000);
  const min = Math.floor(secPerKm / 60);
  const sec = Math.round(secPerKm % 60);
  return `${min}:${String(sec).padStart(2, '0')} /km`;
}

export default function WorkoutModule() {
  const hrAlertLimit = useMemo(() => getAgeBasedHrLimit(), []);
  const [workouts, setWorkouts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [savingWorkout, setSavingWorkout] = useState(false);
  const [parsedPreview, setParsedPreview] = useState(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualForm, setManualForm] = useState({
    workout_date: getLocalDateString(),
    activity_type: 'Running',
    duration_min: '',
    distance_km: '',
    avg_hr: '',
    max_hr: '',
    calories_burned: '',
    note: ''
  });
  const [errorMsg, setErrorMsg] = useState('');
  const [toastMsg, setToastMsg] = useState('');

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(''), 3200);
  };

  const fetchWorkouts = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) return;
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('workouts')
        .select('*')
        .order('workout_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      setWorkouts(data || []);
    } catch (err) {
      setErrorMsg(`โหลดประวัติออกกำลังกายไม่สำเร็จ: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchWorkouts();
    if (!isSupabaseConfigured || !supabase) return undefined;

    const channel = supabase
      .channel('workouts-sync')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'workouts' },
        () => fetchWorkouts()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchWorkouts]);

  const handleTcxFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg('');
    if (!/\.(tcx|xml)$/i.test(file.name)) {
      setErrorMsg('กรุณาเลือกไฟล์นามสกุล .tcx หรือ .xml');
      return;
    }
    if (file.size > MAX_TCX_BYTES) {
      setErrorMsg('ไฟล์ใหญ่เกินไป (สูงสุด 15 MB)');
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseTcxXml(text);
      setParsedPreview(parsed);
    } catch (err) {
      setErrorMsg(err.message || 'อ่านไฟล์ .tcx ไม่สำเร็จ');
    }
  };

  const handleSaveParsedWorkout = async () => {
    if (!supabase || !parsedPreview || savingWorkout) return;
    setSavingWorkout(true);
    setErrorMsg('');
    try {
      // Prevent duplicate upload of the exact same TCX workout
      const isDup = workouts.some(
        (w) =>
          w.workout_date === parsedPreview.workout_date &&
          Number(w.duration_sec || 0) === Number(parsedPreview.duration_sec || 0) &&
          Math.abs(Number(w.distance_m || 0) - Number(parsedPreview.distance_m || 0)) < 1
      );
      if (isDup) {
        setErrorMsg('ไฟล์นี้เคยบันทึกไปแล้ว');
        return;
      }

      // Whitelist allowed columns to prevent mass-assignment
      const payload = {
        workout_date: parsedPreview.workout_date,
        activity_type: parsedPreview.activity_type || 'Running',
        duration_sec: parsedPreview.duration_sec ?? null,
        distance_m: parsedPreview.distance_m ?? null,
        avg_hr: parsedPreview.avg_hr ?? null,
        max_hr: parsedPreview.max_hr ?? null,
        avg_cadence: parsedPreview.avg_cadence ?? null,
        calories_burned: parsedPreview.calories_burned ?? null,
        note: parsedPreview.note || null
      };
      const { error } = await supabase.from('workouts').insert(payload);
      if (error) throw error;
      setParsedPreview(null);
      showToast('บันทึกแล้ว');
      fetchWorkouts();
    } catch {
      setErrorMsg('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
    } finally {
      setSavingWorkout(false);
    }
  };

  const handleManualSave = async (e) => {
    e.preventDefault();
    if (!supabase || savingWorkout) return;
    setSavingWorkout(true);
    try {
      const payload = {
        workout_date: manualForm.workout_date,
        activity_type: manualForm.activity_type,
        duration_sec: Math.round((Number(manualForm.duration_min) || 0) * 60),
        distance_m: Number(((Number(manualForm.distance_km) || 0) * 1000).toFixed(2)),
        avg_hr: manualForm.avg_hr ? Number(manualForm.avg_hr) : null,
        max_hr: manualForm.max_hr ? Number(manualForm.max_hr) : null,
        avg_cadence: null,
        calories_burned: manualForm.calories_burned ? Number(manualForm.calories_burned) : null,
        note: manualForm.note || null
      };
      const { error } = await supabase.from('workouts').insert(payload);
      if (error) throw error;
      setManualOpen(false);
      setManualForm({
        workout_date: getLocalDateString(),
        activity_type: 'Running',
        duration_min: '',
        distance_km: '',
        avg_hr: '',
        max_hr: '',
        calories_burned: '',
        note: ''
      });
      showToast('บันทึกแล้ว');
      fetchWorkouts();
    } catch {
      setErrorMsg('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
    } finally {
      setSavingWorkout(false);
    }
  };

  const handleDeleteWorkout = async (id) => {
    if (!supabase || savingWorkout) return;
    if (!window.confirm('ลบรายการออกกำลังกายนี้ใช่ไหม?')) return;
    setSavingWorkout(true);
    try {
      const { error } = await supabase.from('workouts').delete().eq('id', id);
      if (!error) {
        showToast('ลบรายการแล้ว');
        fetchWorkouts();
      }
    } finally {
      setSavingWorkout(false);
    }
  };

  const isPreviewHrHigh =
    parsedPreview &&
    ((parsedPreview.avg_hr && parsedPreview.avg_hr > hrAlertLimit) ||
      (parsedPreview.max_hr && parsedPreview.max_hr > hrAlertLimit));

  const monthlyStats = useMemo(() => {
    const now = new Date();
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const monthName = now.toLocaleDateString('th-TH', { month: 'long' });
    const inMonth = workouts.filter((w) => (w.workout_date || '').startsWith(ym));
    const totalKm = (
      inMonth.reduce((sum, w) => sum + Number(w.distance_m || 0), 0) / 1000
    ).toFixed(1);
    const totalCal = inMonth.reduce((sum, w) => sum + Number(w.calories_burned || 0), 0);
    return { monthName, count: inMonth.length, totalKm, totalCal };
  }, [workouts]);

  // Concurrent Training & Interference Effect check (last 7 days)
  const weeklyCoach = useMemo(() => {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 6);
    const cutoffStr = getLocalDateString(cutoff);
    const recent = workouts.filter((w) => (w.workout_date || '') >= cutoffStr);

    const cardioDates = new Set();
    const strengthDates = new Set();
    let cardioCount = 0;
    let strengthCount = 0;

    recent.forEach((w) => {
      const type = (w.activity_type || '').toLowerCase();
      if (type.includes('strength') || type.includes('weight')) {
        strengthCount += 1;
        strengthDates.add(w.workout_date);
      } else {
        cardioCount += 1;
        cardioDates.add(w.workout_date);
      }
    });

    const sameDayConflict = Array.from(strengthDates).some((d) => cardioDates.has(d));

    let advice = 'เริ่มบันทึกคาร์ดิโอและเวทแยกวันเพื่อลดไขมันและรักษากล้ามเนื้อ';
    let tone = 'info';
    if (sameDayConflict) {
      advice = 'พบเวทและคาร์ดิโอวันเดียวกัน แนะนำแยกวันเพื่อลดการหักล้างกล้ามเนื้อ';
      tone = 'warn';
    } else if (cardioCount > 0 && strengthCount === 0) {
      advice = 'สัปดาห์นี้มีแต่คาร์ดิโอ แนะนำเสริมเวท 2 วันเพื่อรักษากล้ามเนื้อ';
      tone = 'info';
    } else if (cardioCount > 0 && strengthCount > 0) {
      advice = 'ตารางฝึกสมดุลดี เวทและคาร์ดิโอแยกวันกันช่วยลดไขมันโดยไม่เสียกล้ามเนื้อ';
      tone = 'success';
    }

    return { cardioCount, strengthCount, advice, tone };
  }, [workouts]);

  const snowFlakes = useMemo(
    () => [
      { left: '8%', dur: '4.2s', delay: '0s', size: 5 },
      { left: '19%', dur: '5.1s', delay: '1.1s', size: 4 },
      { left: '31%', dur: '3.9s', delay: '0.6s', size: 6 },
      { left: '44%', dur: '4.8s', delay: '1.8s', size: 4 },
      { left: '57%', dur: '4.3s', delay: '0.3s', size: 5 },
      { left: '68%', dur: '5.4s', delay: '1.4s', size: 6 },
      { left: '79%', dur: '4.0s', delay: '0.9s', size: 4 },
      { left: '91%', dur: '4.9s', delay: '1.6s', size: 5 }
    ],
    []
  );

  return (
    <>
      {toastMsg && <div className="alert alert-success">{toastMsg}</div>}
      {errorMsg && <div className="alert alert-error">{errorMsg}</div>}

      {/* Christmas Monthly Distance Card */}
      <section className="card streak-hero">
        <div className="snow-layer" aria-hidden="true">
          {snowFlakes.map((f, idx) => (
            <span
              key={idx}
              className="snowflake"
              style={{
                left: f.left,
                width: f.size,
                height: f.size,
                animationDuration: f.dur,
                animationDelay: f.delay
              }}
            />
          ))}
        </div>
        <div
          style={{
            position: 'relative',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}
        >
          <div>
            <div style={{ fontSize: 14, opacity: 0.92 }}>
              🎄 สะสมเดือน{monthlyStats.monthName}
            </div>
            <div className="streak-number">{monthlyStats.totalKm} km</div>
            <div style={{ fontSize: 13, opacity: 0.88 }}>
              {monthlyStats.count} ครั้ง • {monthlyStats.totalCal.toLocaleString()} kcal
            </div>
          </div>
          <div style={{ fontSize: 40 }}>🏃‍♂️</div>
        </div>
      </section>

      {/* Concurrent Training 7-Day Insight */}
      <section className="card" style={{ padding: '12px 14px' }}>
        <div className="card-header" style={{ marginBottom: 8 }}>
          <strong style={{ fontSize: 15 }}>วิเคราะห์การฝึก 7 วัน</strong>
          <div style={{ display: 'flex', gap: 6 }}>
            <span className="pill">คาร์ดิโอ {weeklyCoach.cardioCount}</span>
            <span className="pill">เวท {weeklyCoach.strengthCount}</span>
          </div>
        </div>
        <div className={`alert alert-${weeklyCoach.tone}`} style={{ padding: '8px 12px' }}>
          {weeklyCoach.advice}
        </div>
      </section>

      {/* Upload .tcx */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">อัปโหลด .tcx</h2>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setManualOpen((v) => !v)}
          >
            {manualOpen ? 'ปิด' : 'กรอกเอง'}
          </button>
        </div>

        <label
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '18px 12px',
            border: '2px dashed var(--border)',
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface-soft)',
            cursor: 'pointer',
            textAlign: 'center'
          }}
        >
          <span style={{ fontSize: 28 }}>📂</span>
          <strong>เลือกไฟล์ .tcx</strong>
          <input
            type="file"
            onChange={handleTcxFile}
            style={{ display: 'none' }}
          />
        </label>

        {parsedPreview && (
          <div style={{ marginTop: 14 }}>
            <div className="divider" />
            <div className="card-header">
              <strong>ผลการอ่านไฟล์ ({formatThaiDate(parsedPreview.workout_date)})</strong>
              <span className="pill">{parsedPreview.activity_type}</span>
            </div>

            {isPreviewHrHigh && (
              <div className="alert alert-warn" style={{ marginBottom: 10 }}>
                ⚠️ ชีพจรเกิน {hrAlertLimit} bpm (Avg {parsedPreview.avg_hr || '-'} / Max{' '}
                {parsedPreview.max_hr || '-'}) — แนะนำคุมโซนเป็นเดินเร็วสลับวิ่งเหยาะ Zone 2-3
              </div>
            )}

            <div className="grid-3" style={{ marginBottom: 10 }}>
              <div className="stat-box">
                <div className="stat-label">ระยะทาง</div>
                <div className="stat-val">
                  {(parsedPreview.distance_m / 1000).toFixed(2)} km
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">เวลา</div>
                <div className="stat-val">{formatDuration(parsedPreview.duration_sec)}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Pace เฉลี่ย</div>
                <div className="stat-val">
                  {formatPace(parsedPreview.duration_sec, parsedPreview.distance_m)}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Avg / Max HR</div>
                <div className="stat-val">
                  {parsedPreview.avg_hr || '-'} / {parsedPreview.max_hr || '-'}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">รอบขา (Cadence)</div>
                <div className="stat-val">{parsedPreview.avg_cadence || '-'} spm</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">เผาผลาญ</div>
                <div className="stat-val">{parsedPreview.calories_burned || '-'} kcal</div>
              </div>
            </div>

            {parsedPreview.hrZones && (
              <div style={{ marginBottom: 12 }}>
                <div className="field-label" style={{ marginBottom: 6 }}>
                  สัดส่วนโซนหัวใจ
                </div>
                <div
                  style={{
                    display: 'flex',
                    height: 12,
                    borderRadius: 999,
                    overflow: 'hidden',
                    background: '#e2e8f0',
                    marginBottom: 6
                  }}
                >
                  {parsedPreview.hrZones.map((zone) =>
                    zone.pct > 0 ? (
                      <div
                        key={zone.z}
                        style={{ width: `${zone.pct}%`, background: zone.color }}
                        title={`${zone.z}: ${zone.pct}%`}
                      />
                    ) : null
                  )}
                </div>
                <div className="macro-pills" style={{ marginTop: 0 }}>
                  {parsedPreview.hrZones.map((zone) => (
                    <span key={zone.z} className="pill" style={{ fontSize: 12 }}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 999,
                          background: zone.color,
                          display: 'inline-block'
                        }}
                      />
                      {zone.z} {zone.pct}%
                    </span>
                  ))}
                </div>
              </div>
            )}

            <input
              className="input"
              placeholder="โน้ตเพิ่มเติม (เช่น วิ่งสวนสาธารณะ Zone 2)"
              value={parsedPreview.note}
              onChange={(e) => setParsedPreview({ ...parsedPreview, note: e.target.value })}
              style={{ marginBottom: 10 }}
            />

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                onClick={handleSaveParsedWorkout}
              >
                💾 บันทึกสถิตินี้
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setParsedPreview(null)}
              >
                ยกเลิก
              </button>
            </div>
          </div>
        )}

        {manualOpen && (
          <form onSubmit={handleManualSave} style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="divider" />
            <div className="grid-2">
              <div>
                <label className="field-label">วันที่</label>
                <input
                  type="date"
                  className="input"
                  value={manualForm.workout_date}
                  onChange={(e) =>
                    setManualForm({ ...manualForm, workout_date: e.target.value })
                  }
                  required
                />
              </div>
              <div>
                <label className="field-label">กิจกรรม</label>
                <select
                  className="select"
                  value={manualForm.activity_type}
                  onChange={(e) =>
                    setManualForm({ ...manualForm, activity_type: e.target.value })
                  }
                >
                  <option value="Running">Running</option>
                  <option value="Walking">Walking</option>
                  <option value="Cycling">Cycling</option>
                  <option value="Strength">Strength</option>
                </select>
              </div>
            </div>
            <div className="grid-4">
              <input
                type="number"
                className="input"
                placeholder="เวลา (นาที)"
                value={manualForm.duration_min}
                onChange={(e) => setManualForm({ ...manualForm, duration_min: e.target.value })}
              />
              <input
                type="number"
                step="0.01"
                className="input"
                placeholder="ระยะ (km)"
                value={manualForm.distance_km}
                onChange={(e) => setManualForm({ ...manualForm, distance_km: e.target.value })}
              />
              <input
                type="number"
                className="input"
                placeholder="Avg HR"
                value={manualForm.avg_hr}
                onChange={(e) => setManualForm({ ...manualForm, avg_hr: e.target.value })}
              />
              <input
                type="number"
                className="input"
                placeholder="kcal"
                value={manualForm.calories_burned}
                onChange={(e) =>
                  setManualForm({ ...manualForm, calories_burned: e.target.value })
                }
              />
            </div>
            <button type="submit" className="btn btn-soft btn-block">
              + บันทึกการออกกำลังกาย
            </button>
          </form>
        )}
      </section>

      {/* Workout History */}
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">🏅 ประวัติการออกกำลังกาย ({workouts.length})</h2>
          {loading && <span className="muted">กำลังโหลด...</span>}
        </div>

        {workouts.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            ยังไม่มีประวัติการออกกำลังกาย ลองอัปโหลดไฟล์ .tcx จากนาฬิกาได้เลย
          </p>
        ) : (
          <div className="meal-list">
            {workouts.map((w) => {
              const hrHigh =
                (w.avg_hr && w.avg_hr > hrAlertLimit) ||
                (w.max_hr && w.max_hr > hrAlertLimit);
              return (
                <div key={w.id} className="meal-item">
                  <div className="meal-top">
                    <div>
                      <div className="meal-name">
                        {w.activity_type} • {formatThaiDate(w.workout_date)}
                      </div>
                      <div className="meal-macros">
                        {(Number(w.distance_m || 0) / 1000).toFixed(2)} km •{' '}
                        {formatDuration(w.duration_sec)} • Pace{' '}
                        {formatPace(w.duration_sec, w.distance_m)}
                      </div>
                      <div className="meal-macros">
                        HR: {w.avg_hr || '-'} / {w.max_hr || '-'} bpm • Cadence:{' '}
                        {w.avg_cadence || '-'} • {w.calories_burned || '-'} kcal
                      </div>
                      {w.note && <div className="meal-macros">📝 {w.note}</div>}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                      {hrHigh ? (
                        <span className="pill amber">HR &gt; {hrAlertLimit}</span>
                      ) : (
                        <span className="pill green">Zone 2-3</span>
                      )}
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => handleDeleteWorkout(w.id)}
                      >
                        ลบ
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
