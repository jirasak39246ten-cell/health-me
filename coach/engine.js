import { COACH } from './constants.js';

export const toNum = (v, fallback = null) => {
  if (v === null || v === undefined || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : fallback;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r0 = (v) => Math.round(v);
const r1 = (v) => Math.round(v * 10) / 10;
const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : 0);
const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const normalizeName = (s) =>
  String(s ?? '').toLowerCase().replace(/[\s()[\]{}'"._-]+/g, '');

export function normalizeMealType(v) {
  const s = String(v ?? '').toLowerCase();
  if (/(breakfast|เช้า)/.test(s)) return 'breakfast';
  if (/(lunch|กลางวัน|เที่ยง)/.test(s)) return 'lunch';
  if (/(dinner|เย็น|ค่ำ)/.test(s)) return 'dinner';
  if (/(snack|ว่าง|ขนม)/.test(s)) return 'snack';
  return 'other';
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function toLocalDateString(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
export function parseDateString(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? dt : null;
}
export function shiftDate(s, delta) {
  const dt = parseDateString(s);
  if (!dt) return null;
  dt.setDate(dt.getDate() + delta);
  return toLocalDateString(dt);
}
export function daysBetween(a, b) {
  const da = parseDateString(a);
  const db = parseDateString(b);
  if (!da || !db) return null;
  const ua = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate());
  const ub = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate());
  return Math.round((ub - ua) / 86400000);
}
export function dateRange(end, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i -= 1) out.push(shiftDate(end, -i));
  return out;
}
const isWeekend = (dateStr) => {
  const d = parseDateString(dateStr);
  return Boolean(d) && (d.getDay() === 0 || d.getDay() === 6);
};

export function validateProfile(p) {
  const profile = {
    gender: p?.gender === 'male' || p?.gender === 'female' ? p.gender : null,
    age: toNum(p?.age),
    height_cm: toNum(p?.height_cm),
    weight_kg: toNum(p?.weight_kg)
  };
  const missing = [];
  if (!profile.gender) missing.push('gender');
  for (const [k, [lo, hi]] of Object.entries(COACH.PROFILE_RANGE)) {
    if (profile[k] === null || profile[k] < lo || profile[k] > hi) missing.push(k);
  }
  return { ok: missing.length === 0, missing, profile };
}

export function calcBMR(p) {
  return 10 * p.weight_kg + 6.25 * p.height_cm - 5 * p.age + (p.gender === 'male' ? 5 : -161);
}

export function goalDirection(weight, target) {
  if (target === null || target === undefined) return 'maintain';
  const diff = weight - target;
  if (Math.abs(diff) < 0.5) return 'maintain';
  return diff > 0 ? 'lose' : 'gain';
}

export function normalizeWeights(rows) {
  const byDate = new Map();
  for (const r of rows ?? []) {
    const kg = toNum(r?.weight_morning_kg ?? r?.weight_evening_kg ?? r?.weight_kg ?? r?.weight);
    if (kg === null || kg < 25 || kg > 300) continue;
    let date = null;
    if (typeof r?.log_date === 'string') date = r.log_date.slice(0, 10);
    else if (typeof r?.date === 'string') date = r.date.slice(0, 10);
    else if (r?.created_at) {
      const d = new Date(r.created_at);
      if (!Number.isNaN(d.getTime())) date = toLocalDateString(d);
    }
    if (!parseDateString(date)) continue;
    byDate.set(date, kg);
  }
  return [...byDate]
    .map(([date, kg]) => ({ date, kg }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

function linearRegression(pts) {
  const n = pts.length;
  if (n < 2) return null;
  const mx = mean(pts.map((p) => p.x));
  const my = mean(pts.map((p) => p.y));
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of pts) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
    syy += (p.y - my) ** 2;
  }
  if (sxx === 0) return null;
  return { slope: sxy / sxx, r2: syy === 0 ? 0 : (sxy * sxy) / (sxx * syy) };
}

export function weightTrend(weights, endDate, days = 28) {
  const start = shiftDate(endDate, -(days - 1));
  const w = weights.filter((x) => x.date >= start && x.date <= endDate);
  if (!w.length) return { n: 0, latest: null, trendKg: null, slopeKgPerWeek: null };
  let ema = w[0].kg;
  for (let i = 1; i < w.length; i += 1) ema = 0.3 * w[i].kg + 0.7 * ema;
  let slopeKgPerWeek = null;
  const span = daysBetween(w[0].date, w[w.length - 1].date);
  if (w.length >= 3 && span >= 7) {
    const reg = linearRegression(w.map((x) => ({ x: daysBetween(start, x.date), y: x.kg })));
    if (reg) slopeKgPerWeek = r1(reg.slope * 7);
  }
  return { n: w.length, latest: w[w.length - 1], trendKg: r1(ema), slopeKgPerWeek };
}

const emptyDay = (date) => ({
  date,
  cal: 0,
  protein: 0,
  carbs: 0,
  fat: 0,
  count: 0,
  byMeal: { breakfast: 0, lunch: 0, dinner: 0, snack: 0, other: 0 }
});

export function buildDailyTotals(meals) {
  const map = new Map();
  for (const m of meals ?? []) {
    const date = typeof m?.log_date === 'string' ? m.log_date.slice(0, 10) : null;
    if (!parseDateString(date)) continue;
    const t = map.get(date) ?? emptyDay(date);
    const cal = Math.max(0, toNum(m.calories, 0));
    t.cal += cal;
    t.protein += Math.max(0, toNum(m.protein_g, 0));
    t.carbs += Math.max(0, toNum(m.carbs_g, 0));
    t.fat += Math.max(0, toNum(m.fat_g, 0));
    t.count += 1;
    t.byMeal[normalizeMealType(m.meal_type)] += cal;
    map.set(date, t);
  }
  return map;
}

export function summarizeDay({ date, totals, workouts, targets }) {
  const t = totals.get(date) ?? emptyDay(date);
  let burned = 0;
  for (const w of workouts ?? []) {
    if (String(w?.workout_date ?? '').slice(0, 10) === date) {
      burned += clamp(toNum(w.calories_burned, 0), 0, 3000);
    }
  }
  const credit = r0(burned * COACH.EXERCISE_EAT_BACK);
  const base = {
    date,
    meals: t.count,
    calories: r0(t.cal),
    protein: r1(t.protein),
    carbs: r1(t.carbs),
    fat: r1(t.fat),
    byMeal: t.byMeal,
    burned: r0(burned),
    exerciseCredit: credit
  };
  if (!targets) {
    return { ...base, budget: null, remainingKcal: null, proteinLeft: null, pct: null };
  }
  const budget = targets.targetCalories + credit;
  const pct = (v, tg) => (tg > 0 ? r0((v / tg) * 100) : null);
  return {
    ...base,
    budget,
    remainingKcal: r0(budget - t.cal),
    proteinLeft: r0(Math.max(0, targets.protein_g - t.protein)),
    pct: {
      calories: pct(t.cal, budget),
      protein: pct(t.protein, targets.protein_g),
      carbs: pct(t.carbs, targets.carbs_g),
      fat: pct(t.fat, targets.fat_g)
    }
  };
}

export function weeklyStats(totals, endDate, n = 7) {
  const days = dateRange(endDate, n)
    .map((d) => totals.get(d))
    .filter((d) => d && d.cal >= COACH.INCOMPLETE_DAY_KCAL);
  return {
    loggedDays: days.length,
    avgCalories: days.length ? r0(mean(days.map((d) => d.cal))) : null,
    avgProtein: days.length ? r0(mean(days.map((d) => d.protein))) : null
  };
}

export function estimateAdaptiveTDEE({ totals, weights, endDate, formulaTdee }) {
  const A = COACH.ADAPTIVE;
  const start = shiftDate(endDate, -(A.WINDOW_DAYS - 1));
  const intake = dateRange(endDate, A.WINDOW_DAYS)
    .map((d) => totals.get(d))
    .filter((d) => d && d.cal >= COACH.INCOMPLETE_DAY_KCAL)
    .map((d) => d.cal);
  if (intake.length < A.MIN_VALID_DAYS) {
    return {
      status: 'insufficient',
      reason: 'valid_days',
      validDays: intake.length,
      need: A.MIN_VALID_DAYS
    };
  }
  const w = weights.filter((x) => x.date >= start && x.date <= endDate);
  if (w.length < A.MIN_WEIGHTS) {
    return { status: 'insufficient', reason: 'weights', weights: w.length, need: A.MIN_WEIGHTS };
  }
  if (daysBetween(w[0].date, w[w.length - 1].date) < A.MIN_SPAN_DAYS) {
    return { status: 'insufficient', reason: 'span', need: A.MIN_SPAN_DAYS };
  }
  const reg = linearRegression(w.map((x) => ({ x: daysBetween(start, x.date), y: x.kg })));
  if (!reg) return { status: 'insufficient', reason: 'regression' };
  const avgIntake = mean(intake);
  const raw = avgIntake - reg.slope * COACH.KCAL_PER_KG;
  if (raw < formulaTdee * 0.65 || raw > formulaTdee * 1.6) {
    return { status: 'implausible', raw: r0(raw) };
  }
  const confidence =
    intake.length >= 17 && w.length >= 8 && reg.r2 >= 0.5
      ? 'high'
      : intake.length >= 13 && w.length >= 5
        ? 'medium'
        : 'low';
  const blend = { low: 0.3, medium: 0.6, high: 0.85 }[confidence];
  return {
    status: 'ok',
    value: r0(blend * raw + (1 - blend) * formulaTdee),
    raw: r0(raw),
    formula: r0(formulaTdee),
    confidence,
    validDays: intake.length,
    weights: w.length,
    avgIntake: r0(avgIntake),
    slopeKgPerWeek: r1(reg.slope * 7)
  };
}

export function buildTargets({ profile, goals, adaptive, bmr }) {
  const formulaTdee = bmr * COACH.DEFAULT_ACTIVITY;
  const maintenance = adaptive?.status === 'ok' ? adaptive.value : formulaTdee;
  const targetW = toNum(goals?.target_weight_kg);
  const direction = goalDirection(profile.weight_kg, targetW);
  const maxDeficit = (profile.weight_kg * COACH.MAX_LOSS_PCT_PER_WEEK * COACH.KCAL_PER_KG) / 7;
  const floor = r0(Math.max(COACH.MIN_KCAL[profile.gender], maintenance - maxDeficit));

  let suggested = maintenance;
  if (direction === 'lose') suggested = clamp(maintenance - 500, floor, maintenance);
  if (direction === 'gain') suggested = maintenance + 300;
  suggested = r0(suggested);

  const userTarget = toNum(goals?.target_calories);
  const hasUserTarget = userTarget !== null && userTarget > 0;
  const targetCalories = hasUserTarget ? r0(userTarget) : suggested;

  const warnings = [];
  if (hasUserTarget) {
    if (direction === 'lose' && userTarget < floor) {
      warnings.push({
        id: 'below_floor',
        severity: 'danger',
        text: `เป้า ${r0(userTarget)} kcal ต่ำกว่าระดับที่แนะนำ (${floor} kcal)`
      });
    }
    if (userTarget < bmr) {
      warnings.push({
        id: 'below_bmr',
        severity: 'warn',
        text: `เป้าต่ำกว่า BMR (${r0(bmr)} kcal) ไม่แนะนำให้กินต่ำกว่านี้ต่อเนื่อง`
      });
    }
    if (direction === 'lose' && userTarget >= maintenance) {
      warnings.push({
        id: 'no_deficit',
        severity: 'warn',
        text: 'เป้าแคลอรี่ไม่ต่ำกว่าที่ร่างกายใช้ น้ำหนักอาจไม่ลดตามเป้า'
      });
    }
    if (direction === 'gain' && userTarget <= maintenance) {
      warnings.push({
        id: 'no_surplus',
        severity: 'warn',
        text: 'เป้าแคลอรี่ไม่สูงกว่าที่ร่างกายใช้ น้ำหนักอาจไม่เพิ่มตามเป้า'
      });
    }
  }

  const protein_g = Math.min(
    200,
    r0(
      toNum(goals?.target_protein_g) > 0
        ? toNum(goals.target_protein_g)
        : profile.weight_kg * COACH.PROTEIN_G_PER_KG[direction]
    )
  );
  const fat_g = r0(
    Math.max(profile.weight_kg * COACH.MIN_FAT_G_PER_KG, (targetCalories * COACH.FAT_KCAL_SHARE) / 9)
  );
  const carbs_g = r0(Math.max(0, (targetCalories - protein_g * 4 - fat_g * 9) / 4));

  return {
    bmr: r0(bmr),
    maintenance: r0(maintenance),
    maintenanceSource: adaptive?.status === 'ok' ? 'measured' : 'formula',
    direction,
    targetCalories,
    suggestedCalories: suggested,
    hasUserTarget,
    calFloor: floor,
    protein_g,
    fat_g,
    carbs_g,
    weeklyChangeKg: r1(((targetCalories - maintenance) * 7) / COACH.KCAL_PER_KG),
    warnings
  };
}

export function projectEta({ profile, targets, goals, endDate }) {
  const target = toNum(goals?.target_weight_kg);
  if (target === null) return { status: 'no_target' };
  const dir = goalDirection(profile.weight_kg, target);
  if (dir === 'maintain') return { status: 'reached' };
  const net0 = targets.targetCalories - targets.maintenance;
  if ((dir === 'lose' && net0 >= 0) || (dir === 'gain' && net0 <= 0)) {
    return { status: 'wrong_direction' };
  }
  const measured = targets.maintenanceSource === 'measured';
  let w = profile.weight_kg;
  for (let wk = 1; wk <= 156; wk += 1) {
    const adapt = !measured && dir === 'lose' && wk > 4 ? COACH.UNMEASURED_ADAPT : 1;
    const tdee = (targets.maintenance + (w - profile.weight_kg) * COACH.TDEE_PER_KG) * adapt;
    w += ((targets.targetCalories - tdee) * 7) / COACH.KCAL_PER_KG;
    if ((dir === 'lose' && w <= target) || (dir === 'gain' && w >= target)) {
      return {
        status: 'ok',
        weeks: wk,
        etaDate: shiftDate(endDate, wk * 7),
        weeklyChangeKg: targets.weeklyChangeKg
      };
    }
  }
  return { status: 'too_long' };
}

function streakFromEnd(days, pred) {
  let n = 0;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    if (days[i] && days[i].cal >= COACH.INCOMPLETE_DAY_KCAL && pred(days[i])) n += 1;
    else break;
  }
  return n;
}

export function detectPatterns({ totals, targets, endDate }) {
  const out = [];
  const days = dateRange(endDate, 14).map((d) => totals.get(d) ?? null);
  const valid = days.filter((d) => d && d.cal >= COACH.INCOMPLETE_DAY_KCAL);
  const logged7 = days.slice(-7).filter((d) => d && d.cal >= COACH.INCOMPLETE_DAY_KCAL).length;

  if (logged7 < 4) {
    out.push({
      id: 'low_logging',
      severity: 'warn',
      title: 'บันทึกยังไม่ครบ',
      detail: `7 วันล่าสุดบันทึกครบ ${logged7} วัน`,
      action: 'ลองบันทึกให้ได้อย่างน้อย 5 วันต่อสัปดาห์'
    });
  }

  if (targets && valid.length >= 6) {
    const wk = valid.filter((d) => isWeekend(d.date));
    const wd = valid.filter((d) => !isWeekend(d.date));
    if (wk.length >= 2 && wd.length >= 3) {
      const diff = mean(wk.map((d) => d.cal)) - mean(wd.map((d) => d.cal));
      if (diff >= 300) {
        out.push({
          id: 'weekend_over',
          severity: 'warn',
          title: 'วันหยุดกินมากกว่าวันธรรมดา',
          detail: `เฉลี่ยวันหยุดมากกว่าวันธรรมดาราว ${r0(diff)} kcal`,
          action: 'วางแผนมื้อหนักของวันหยุดไว้ล่วงหน้า'
        });
      }
    }
    const totalCal = sum(valid.map((d) => d.cal));
    const dinnerShare = totalCal > 0 ? sum(valid.map((d) => d.byMeal.dinner)) / totalCal : 0;
    if (dinnerShare >= 0.5) {
      out.push({
        id: 'dinner_heavy',
        severity: 'info',
        title: 'มื้อค่ำเป็นสัดส่วนใหญ่',
        detail: `มื้อค่ำคิดเป็น ${r0(dinnerShare * 100)}% ของแคลอรี่ทั้งหมด`,
        action: 'ลองย้ายโปรตีนบางส่วนไปมื้อเช้าหรือกลางวัน'
      });
    }
    const pLow = streakFromEnd(days, (d) => d.protein < targets.protein_g * 0.8);
    if (pLow >= 3) {
      out.push({
        id: 'protein_low',
        severity: 'warn',
        title: `โปรตีนต่ำกว่าเป้า ${pLow} วันติด`,
        detail: `ต่ำกว่า 80% ของเป้า (${targets.protein_g} g)`,
        action: 'เพิ่มโปรตีนในมื้อเช้า เช่น ไข่ นมโปรตีน หรืออกไก่'
      });
    }
    const over = streakFromEnd(days, (d) => d.cal > targets.targetCalories * 1.1);
    if (over >= 3) {
      out.push({
        id: 'over_target',
        severity: 'warn',
        title: `กินเกินเป้า ${over} วันติด`,
        detail: 'เกินเป้ามากกว่า 10% ต่อเนื่อง',
        action: 'ปรับมื้อถัดไปให้เบาลง ไม่ต้องอดชดเชย'
      });
    }
    const under = days
      .slice(-7)
      .filter((d) => d && d.cal >= COACH.INCOMPLETE_DAY_KCAL && d.cal < targets.bmr).length;
    if (under >= 3) {
      out.push({
        id: 'under_bmr',
        severity: 'danger',
        title: 'กินต่ำกว่า BMR บ่อย',
        detail: `${under} ใน 7 วันล่าสุด กินต่ำกว่า ${targets.bmr} kcal`,
        action: 'การกินน้อยเกินไปต่อเนื่องส่งผลเสียต่อการเผาผลาญ'
      });
    }
    const pHit = days
      .slice(-7)
      .filter((d) => d && d.cal >= COACH.INCOMPLETE_DAY_KCAL && d.protein >= targets.protein_g * 0.9)
      .length;
    if (pHit >= 5) {
      out.push({
        id: 'protein_good',
        severity: 'good',
        title: 'โปรตีนถึงเป้าสม่ำเสมอ',
        detail: `ถึงเป้า ${pHit} จาก 7 วัน`,
        action: 'รักษาจังหวะนี้ไว้'
      });
    }
  }

  return out;
}

function normalizeFood(raw) {
  const name = String(raw?.food_name ?? '').trim();
  const calories = toNum(raw?.calories);
  if (!name || calories === null || calories <= 0) return null;
  return {
    food_name: name.slice(0, 120),
    calories,
    protein_g: Math.max(0, toNum(raw.protein_g, 0)),
    carbs_g: Math.max(0, toNum(raw.carbs_g, 0)),
    fat_g: Math.max(0, toNum(raw.fat_g, 0)),
    serving_note: raw?.serving_note ? String(raw.serving_note).slice(0, 60) : ''
  };
}

export function suggestFoods({ summary, foods, frequency, eatenToday, limit = 5 }) {
  if (!summary || summary.remainingKcal === null) return { items: [], reason: 'no_profile' };
  const kcalLeft = summary.remainingKcal;
  const pGap = summary.proteinLeft;
  if (kcalLeft < 60) return { items: [], reason: 'no_budget' };
  if (pGap < 5) return { items: [], reason: 'protein_met' };

  const seen = new Set();
  const pool = [];
  for (const raw of foods ?? []) {
    const f = normalizeFood(raw);
    if (!f) continue;
    const key = normalizeName(f.food_name);
    if (seen.has(key)) continue;
    seen.add(key);
    if (f.calories > kcalLeft * 1.05 || f.protein_g < 3) continue;
    pool.push({ ...f, key });
  }
  pool.sort((a, b) => b.protein_g / b.calories - a.protein_g / a.calories);
  const top = pool.slice(0, 25);

  const bundles = top.map((f) => [f]);
  for (let i = 0; i < top.length; i += 1) {
    for (let j = i + 1; j < top.length; j += 1) {
      if (top[i].calories + top[j].calories <= kcalLeft * 1.05) bundles.push([top[i], top[j]]);
    }
  }

  const scored = bundles
    .map((b) => {
      const P = sum(b.map((f) => f.protein_g));
      const F = sum(b.map((f) => f.fat_g));
      const K = sum(b.map((f) => f.calories));
      const pFill = Math.min(P, pGap) / pGap;
      const density = (P / K) * 100;
      const fatShare = (F * 9) / K;
      const fit = K / kcalLeft;
      const freq = Math.min(
        b.reduce((s, f) => s + (frequency?.get(f.key) ?? 0), 0) / b.length / 5,
        1
      );
      const repeat = b.some((f) => eatenToday?.has(f.key)) ? 0.1 : 0;
      const score =
        0.55 * pFill +
        0.25 * Math.min(density / 10, 1) -
        0.15 * Math.max(0, fatShare - 0.35) -
        0.2 * Math.max(0, fit - 1) +
        0.1 * freq -
        repeat;
      return { foods: b, protein: r0(P), calories: r0(K), score };
    })
    .filter((x) => x.protein >= 5)
    .sort((a, b) => b.score - a.score);

  const singles = scored.filter((x) => x.foods.length === 1).slice(0, Math.max(1, limit - 2));
  const pairs = scored.filter((x) => x.foods.length === 2).slice(0, 2);
  const items = [...singles, ...pairs].slice(0, limit).map((x) => ({
    foods: x.foods.map(({ key, ...rest }) => rest),
    protein: x.protein,
    calories: x.calories,
    reason: `โปรตีน ${x.protein}g • ${x.calories} kcal`
  }));
  return { items, reason: items.length ? 'ok' : 'no_match' };
}

export function buildHistory(meals) {
  const by = new Map();
  for (const m of meals ?? []) {
    const k = normalizeName(m?.food_name);
    const c = toNum(m?.calories);
    if (!k || c === null || c <= 0) continue;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(c);
  }
  const out = new Map();
  for (const [k, arr] of by) if (arr.length >= 2) out.set(k, { median: median(arr), n: arr.length });
  return out;
}

export function buildFrequency(meals) {
  const f = new Map();
  for (const m of meals ?? []) {
    const k = normalizeName(m?.food_name);
    if (k) f.set(k, (f.get(k) ?? 0) + 1);
  }
  return f;
}

export function validateParsedItems({ items, targets, summary, history }) {
  const issues = [];
  const cleaned = [];
  const list = Array.isArray(items) ? items.slice(0, 30) : [];
  const dayBudget = summary?.budget ?? targets?.targetCalories ?? null;

  for (const raw of list) {
    const name = String(raw?.food_name ?? '')
      .replace(/[\u0000-\u001f]/g, ' ')
      .trim()
      .slice(0, 120);
    const cal = toNum(raw?.calories);
    if (!name || cal === null || cal < 0 || cal > COACH.HARD_MEAL_KCAL) {
      issues.push({ code: 'invalid_removed', name: name || 'ไม่มีชื่อ' });
      continue;
    }
    const p = toNum(raw?.protein_g);
    const c = toNum(raw?.carbs_g);
    const f = toNum(raw?.fat_g);
    const item = {
      food_name: name,
      calories: r0(cal),
      protein_g: r1(Math.max(0, p ?? 0)),
      carbs_g: r1(Math.max(0, c ?? 0)),
      fat_g: r1(Math.max(0, f ?? 0)),
      flags: []
    };
    if (p === null || c === null || f === null) item.flags.push('macros_missing');

    const kcalFromMacros = item.protein_g * 4 + item.carbs_g * 4 + item.fat_g * 9;
    if (
      item.calories > 50 &&
      kcalFromMacros > 0 &&
      Math.abs(kcalFromMacros - item.calories) / item.calories > 0.35
    ) {
      item.flags.push('macro_mismatch');
      item.suggested_calories = r0(kcalFromMacros);
    }
    if (item.calories >= COACH.SANE_MEAL_KCAL) item.flags.push('too_high');
    else if (dayBudget && item.calories > dayBudget * COACH.BIG_MEAL_SHARE) {
      item.flags.push('big_meal');
    }

    const h = history?.get(normalizeName(name));
    if (h && h.median > 0 && Math.abs(item.calories - h.median) / h.median > 0.35) {
      item.flags.push('personal_deviation');
      item.personal_median = r0(h.median);
    }
    cleaned.push(item);
  }
  const needsConfirm = cleaned.some((i) => i.flags.some((x) => x !== 'macros_missing'));
  return { items: cleaned, issues, needsConfirm };
}

export const stripFlags = (items) =>
  items.map(({ food_name, calories, protein_g, carbs_g, fat_g }) => ({
    food_name,
    calories,
    protein_g,
    carbs_g,
    fat_g
  }));

export const FLAG_TEXT = {
  macros_missing: 'ค่าสารอาหารบางตัวหายไป ระบบใส่ 0 ให้',
  macro_mismatch: 'แคลอรี่ไม่ตรงกับโปรตีน/คาร์บ/ไขมัน',
  too_high: 'แคลอรี่สูงผิดปกติสำหรับมื้อเดียว',
  big_meal: 'มื้อนี้เกินครึ่งของงบแคลอรี่ทั้งวัน',
  personal_deviation: 'ต่างจากที่คุณเคยบันทึกอาหารนี้มาก'
};

export function buildCoachContext({
  date,
  profile: rawProfile,
  goals,
  meals,
  workouts,
  weightRows,
  myFoods,
  catalog = []
}) {
  const endDate = parseDateString(date) ? date : toLocalDateString();
  const totals = buildDailyTotals(meals);
  const pv = validateProfile(rawProfile);
  const weights = normalizeWeights(weightRows);
  const history = buildHistory(meals);
  const frequency = buildFrequency(meals);
  const trend = weightTrend(weights, endDate);
  const weekly = weeklyStats(totals, endDate, 7);

  if (!pv.ok) {
    return {
      date: endDate,
      profileOk: false,
      missing: pv.missing,
      targets: null,
      adaptive: null,
      today: summarizeDay({ date: endDate, totals, workouts, targets: null }),
      weekly,
      trend,
      history,
      eta: { status: 'no_profile' },
      patterns: detectPatterns({ totals, targets: null, endDate }),
      suggestions: { items: [], reason: 'no_profile' }
    };
  }
  const bmr = calcBMR(pv.profile);
  const adaptive = estimateAdaptiveTDEE({
    totals,
    weights,
    endDate,
    formulaTdee: bmr * COACH.DEFAULT_ACTIVITY
  });
  const targets = buildTargets({ profile: pv.profile, goals, adaptive, bmr });
  const today = summarizeDay({ date: endDate, totals, workouts, targets });
  const eatenToday = new Set(
    (meals ?? [])
      .filter((m) => String(m?.log_date).slice(0, 10) === endDate)
      .map((m) => normalizeName(m.food_name))
  );
  const foods = [...(myFoods ?? []), ...catalog];
  return {
    date: endDate,
    profileOk: true,
    missing: [],
    profile: pv.profile,
    goals,
    targets,
    adaptive,
    today,
    weekly,
    trend,
    history,
    eta: projectEta({ profile: pv.profile, targets, goals, endDate }),
    patterns: detectPatterns({ totals, targets, endDate }),
    suggestions: suggestFoods({ summary: today, foods, frequency, eatenToday })
  };
}

export function buildAiContext(ctx, mealType) {
  if (!ctx?.profileOk) return null;
  return {
    goal: ctx.targets.direction,
    mealType: ['breakfast', 'lunch', 'dinner', 'snack'].includes(mealType) ? mealType : null,
    targetKcal: ctx.targets.targetCalories,
    kcalRemaining: ctx.today.remainingKcal,
    proteinLeft: ctx.today.proteinLeft
  };
}

export function buildFactsForAI(ctx) {
  if (!ctx?.profileOk) return { profileOk: false };
  return {
    profileOk: true,
    goal: ctx.targets.direction,
    targetKcal: ctx.targets.targetCalories,
    bmr: ctx.targets.bmr,
    maintenance: ctx.targets.maintenance,
    maintenanceSource: ctx.targets.maintenanceSource,
    todayKcal: ctx.today.calories,
    kcalRemaining: ctx.today.remainingKcal,
    proteinToday: ctx.today.protein,
    proteinTarget: ctx.targets.protein_g,
    proteinLeft: ctx.today.proteinLeft,
    weekLoggedDays: ctx.weekly.loggedDays,
    weekAvgKcal: ctx.weekly.avgCalories ?? 0,
    weekAvgProtein: ctx.weekly.avgProtein ?? 0,
    weightTrendPerWeek: ctx.trend.slopeKgPerWeek ?? 0,
    etaStatus: ctx.eta.status,
    etaWeeks: ctx.eta.weeks ?? 0,
    patterns: ctx.patterns.map((p) => p.id.replace(/[^a-z_]/g, ''))
  };
}

export function answerQuestion(question, ctx) {
  const q = String(question ?? '').toLowerCase();
  if (!ctx?.profileOk) {
    return {
      handled: true,
      text: 'กรุณากรอกข้อมูลร่างกายให้ครบในหน้าข้อมูลร่างกายก่อนครับ'
    };
  }
  const t = ctx.targets;
  const d = ctx.today;
  if (/(เหลือ.*(แคล|kcal|กิน))|(แคล.*เหลือ)/.test(q)) {
    return {
      handled: true,
      text:
        d.remainingKcal >= 0
          ? `วันนี้กินไปแล้ว ${d.calories} kcal เหลืออีก ${d.remainingKcal} kcal`
          : `วันนี้เกินงบ ${Math.abs(d.remainingKcal)} kcal ปรับมื้อถัดไปให้เบาลงพอ`
    };
  }
  if (/โปรตีน/.test(q)) {
    return {
      handled: true,
      text: `โปรตีนวันนี้ ${d.protein} / ${t.protein_g} g เหลืออีก ${d.proteinLeft} g`
    };
  }
  if (/(เฉลี่ย|สัปดาห์นี้|7 วัน)/.test(q)) {
    const w = ctx.weekly;
    return {
      handled: true,
      text: w.loggedDays
        ? `7 วันล่าสุดบันทึกครบ ${w.loggedDays} วัน เฉลี่ย ${w.avgCalories} kcal โปรตีน ${w.avgProtein} g/วัน`
        : 'สัปดาห์นี้ยังไม่มีวันที่บันทึกครบพอจะหาค่าเฉลี่ย'
    };
  }
  if (/(tdee|เผาผลาญ)/.test(q)) {
    const a = ctx.adaptive;
    return {
      handled: true,
      text:
        t.maintenanceSource === 'measured'
          ? `TDEE ประมาณ ${t.maintenance} kcal จากข้อมูลจริง (ความมั่นใจ ${a.confidence})`
          : `TDEE ประมาณ ${t.maintenance} kcal จากสูตร ต้องบันทึกอาหารและน้ำหนักต่อเนื่อง 2-3 สัปดาห์เพื่อปรับตามจริง`
    };
  }
  if (/(น้ำหนัก.*(แนวโน้ม|ลด|ขึ้น|เปลี่ยน))|เทรนด์/.test(q)) {
    const tr = ctx.trend;
    return {
      handled: true,
      text:
        tr.slopeKgPerWeek === null
          ? 'ข้อมูลน้ำหนักยังไม่พอ ต้องมีอย่างน้อย 3 ค่า ห่างกันเกิน 7 วัน'
          : `แนวโน้มน้ำหนัก ${tr.slopeKgPerWeek > 0 ? '+' : ''}${tr.slopeKgPerWeek} กก./สัปดาห์ (ค่าเฉลี่ย ${tr.trendKg} กก.)`
    };
  }
  if (/(ถึงเป้า|เมื่อไหร่|กี่สัปดาห์|eta)/.test(q)) {
    const e = ctx.eta;
    const msg =
      {
        ok: `คาดว่าถึงเป้าราว ${e.weeks} สัปดาห์ (ประมาณ ${e.etaDate})`,
        no_target: 'ยังไม่ได้ตั้งน้ำหนักเป้าหมาย',
        reached: 'น้ำหนักอยู่ใกล้เป้าหมายแล้ว',
        wrong_direction: 'เป้าแคลอรี่ปัจจุบันไม่พาไปสู่เป้าหมายน้ำหนัก',
        too_long: 'ด้วยเป้าปัจจุบันใช้เวลานานเกิน 3 ปี ควรปรับเป้า'
      }[e.status] ?? 'ยังประเมินไม่ได้';
    return { handled: true, text: msg };
  }
  if (/(กินอะไรดี|แนะนำ|เมนู)/.test(q)) {
    const s = ctx.suggestions;
    if (s.reason === 'no_budget') return { handled: true, text: 'วันนี้แคลอรี่เหลือน้อยมากแล้ว' };
    if (s.reason === 'protein_met') return { handled: true, text: 'โปรตีนวันนี้ถึงเป้าแล้ว' };
    if (!s.items.length) {
      return { handled: true, text: 'ยังไม่พบเมนูที่เหมาะ ลองเพิ่มเมนูประจำในคลังอาหาร' };
    }
    const top = s.items[0];
    return {
      handled: true,
      text: `แนะนำ ${top.foods.map((f) => f.food_name).join(' + ')} • ${top.reason}`
    };
  }
  return { handled: false, text: '' };
}
