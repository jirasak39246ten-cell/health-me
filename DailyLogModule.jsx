import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  supabase,
  isSupabaseConfigured,
  getLocalDateString,
  shiftDateString
} from './supabaseClient.js';
import { useCoachData } from './coach/useCoachData.js';
import {
  buildAiContext,
  validateParsedItems,
  stripFlags,
  FLAG_TEXT
} from './coach/engine.js';

const AI_CACHE_KEY = 'healthme_ai_cache_v1';

const AI_ERROR_MESSAGES = {
  quota_daily: 'โควต้า AI วันนี้หมดแล้ว (รีเซ็ต 15:00 น.) ระหว่างนี้กด + กรอกเองได้เลย',
  rate_limited: 'ส่งข้อความถี่เกินไป รอสักครู่แล้วลองใหม่',
  overloaded: 'AI ไม่ว่างชั่วคราว ลองกดเพิ่มอีกครั้งในอีกสักครู่',
  timeout: 'ใช้เวลานานเกินไป ลองพิมพ์สั้นลงหรือกด + กรอกเอง',
  no_food: 'ไม่พบรายการอาหาร ลองพิมพ์ชื่ออาหารให้ชัดเจนขึ้น',
  auth: 'ระบบ AI ตั้งค่าไม่ถูกต้อง',
  model_not_found: 'ระบบ AI ตั้งค่าไม่ถูกต้อง',
  bad_request: 'ข้อมูลไม่ถูกต้อง ลองพิมพ์ใหม่อีกครั้ง'
};

function formatAiError(codeOrMsg) {
  if (AI_ERROR_MESSAGES[codeOrMsg]) return AI_ERROR_MESSAGES[codeOrMsg];
  return typeof codeOrMsg === 'string' && codeOrMsg.trim()
    ? codeOrMsg
    : 'วิเคราะห์ไม่สำเร็จ ลองอีกครั้งหรือกด + กรอกเอง';
}

function getCachedAiItems(key) {
  try {
    const map = JSON.parse(localStorage.getItem(AI_CACHE_KEY) || '{}');
    const entry = map[key];
    if (entry && Date.now() - entry.ts < 7 * 24 * 60 * 60 * 1000 && Array.isArray(entry.items)) {
      return entry.items;
    }
  } catch {
    // ignore
  }
  return null;
}

function setCachedAiItems(key, items) {
  try {
    const map = JSON.parse(localStorage.getItem(AI_CACHE_KEY) || '{}');
    map[key] = { ts: Date.now(), items };
    // Keep cache compact (latest 40 queries)
    const keys = Object.keys(map);
    if (keys.length > 40) {
      keys.sort((a, b) => (map[a]?.ts || 0) - (map[b]?.ts || 0));
      keys.slice(0, keys.length - 40).forEach((k) => delete map[k]);
    }
    localStorage.setItem(AI_CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function getThaiDayName(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString('th-TH', { weekday: 'long' });
}

/**
 * Compress a photo from camera/gallery to a small JPEG base64 (max 1024px)
 * so it uploads fast on mobile and stays well under Vercel body limits.
 */
function compressImageToBase64(file, maxDim = 1024, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64 = dataUrl.split(',')[1] || '';
      resolve({ base64, mimeType: 'image/jpeg' });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('อ่านรูปภาพไม่สำเร็จ'));
    };
    img.src = url;
  });
}

function getShortThaiDay(dateStr) {
  return getThaiDayName(dateStr).replace(/^วัน/, '');
}

/**
 * Extract quantity number from food name (ignores brand names like "7-11" or "350ml").
 * Examples: "กล้วยหอม 2 ลูก" -> 2, "ไข่ต้ม 3 ฟอง" -> 3, "อกไก่ 150 กรัม" -> 150, "กล้วยหอม" -> 1
 */
function extractFoodQty(name) {
  if (!name) return 1;
  // Remove "7-11" so "7" or "11" isn't treated as quantity
  const cleaned = String(name).replace(/7-11/g, '');
  // Match number followed by Thai/common unit or standalone number
  const unitMatch = cleaned.match(
    /(\d+(?:\.\d+)?)\s*(?:ลูก|ฟอง|จาน|ชาม|ถ้วย|ขวด|กล่อง|ชิ้น|ไม้|คำ|ทัพพี|ช้อน|ซอง|แก้ว|กระป๋อง|อัน|แผ่น|แท่ง|กรัม|ก\.|g|ml|มล\.|กก\.|kg|x|×)/i
  );
  if (unitMatch) return Number(unitMatch[1]) || 1;
  const anyNum = cleaned.match(/(?:^|\s)(\d+(?:\.\d+)?)(?:\s|$)/);
  if (anyNum) return Number(anyNum[1]) || 1;
  return 1;
}

function replaceFoodQty(name, newQty) {
  if (!name) return name;
  const qtyStr = Number.isInteger(newQty) ? String(newQty) : String(Number(newQty.toFixed(1)));
  const safe = String(name).replace(/7-11/g, '__SEVEN__');
  const unitRegex =
    /(\d+(?:\.\d+)?)(\s*(?:ลูก|ฟอง|จาน|ชาม|ถ้วย|ขวด|กล่อง|ชิ้น|ไม้|คำ|ทัพพี|ช้อน|ซอง|แก้ว|กระป๋อง|อัน|แผ่น|แท่ง|กรัม|ก\.|g|ml|มล\.|กก\.|kg|x|×))/i;
  if (unitRegex.test(safe)) {
    return safe.replace(unitRegex, `${qtyStr}$2`).replace(/__SEVEN__/g, '7-11');
  }
  const numRegex = /(^|\s)(\d+(?:\.\d+)?)(\s|$)/;
  if (numRegex.test(safe)) {
    return safe.replace(numRegex, `$1${qtyStr}$3`).replace(/__SEVEN__/g, '7-11');
  }
  return `${name.trim()} ${qtyStr}`;
}

function CalRing({ pct, over }) {
  const r = 13;
  const c = 2 * Math.PI * r;
  const offset = c - (Math.min(100, Math.max(0, pct)) / 100) * c;
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" style={{ flexShrink: 0 }}>
      <circle cx="17" cy="17" r={r} fill="none" stroke="#e2e8f0" strokeWidth="4" />
      <circle
        cx="17"
        cy="17"
        r={r}
        fill="none"
        stroke={over ? '#dc2626' : '#0f766e'}
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform="rotate(-90 17 17)"
      />
    </svg>
  );
}

export default function DailyLogModule({
  goals,
  myFoods = [],
  onRefreshShared,
  onOpenMenu,
  onOpenCoach
}) {
  const [today, setToday] = useState(() => getLocalDateString());
  const [logDate, setLogDate] = useState(() => getLocalDateString());
  const [meals, setMeals] = useState([]);
  const [loadingDay, setLoadingDay] = useState(false);
  const [pendingCheck, setPendingCheck] = useState(null);
  const { ctx: coachCtx, reload: reloadCoach } = useCoachData({
    date: logDate,
    goals,
    myFoods
  });

  // Midnight rollover: update `today` (and `logDate` if still on previous today) when returning to app
  useEffect(() => {
    const syncToday = () => {
      if (document.visibilityState !== 'visible') return;
      const nowToday = getLocalDateString();
      setToday((prevToday) => {
        if (prevToday !== nowToday) {
          setLogDate((prevLog) => (prevLog === prevToday ? nowToday : prevLog));
          return nowToday;
        }
        return prevToday;
      });
    };
    document.addEventListener('visibilitychange', syncToday);
    return () => document.removeEventListener('visibilitychange', syncToday);
  }, []);

  // Day Picker Bar & Mini Calendar Popup state
  const [dayPickerOpen, setDayPickerOpen] = useState(false);
  const [calOpen, setCalOpen] = useState(false);
  const [calMonth, setCalMonth] = useState(() => {
    const [y, m] = today.split('-').map(Number);
    return { year: y, month: m - 1 };
  });
  const [loggedDatesInMonth, setLoggedDatesInMonth] = useState(() => new Set());
  const dayStripRef = useRef(null);

  // Notepad inline input & focus state for suggestion bar
  const [foodText, setFoodText] = useState('');
  const [inputFocused, setInputFocused] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [savingMeal, setSavingMeal] = useState(false);
  const [parseError, setParseError] = useState('');
  const [loadError, setLoadError] = useState('');
  const inputRef = useRef(null);
  const fetchSeqRef = useRef(0);

  // Manual entry drawer
  const [manualOpen, setManualOpen] = useState(false);
  const [manualForm, setManualForm] = useState({
    food_name: '',
    calories: '',
    protein_g: '',
    carbs_g: '',
    fat_g: ''
  });

  // Expanded/editing meal row (with baseline for auto quantity scaling & AI recalc)
  const [expandedMealId, setExpandedMealId] = useState(null);
  const [editMealForm, setEditMealForm] = useState({});
  const [recalcBusy, setRecalcBusy] = useState(false);
  const editBaseRef = useRef(null);
  const editMacrosTouchedRef = useRef(false);
  const photoInputRef = useRef(null);

  const [statusMsg, setStatusMsg] = useState('');
  const [undoMeal, setUndoMeal] = useState(null);
  const undoTimerRef = useRef(null);
  const [missedYesterday, setMissedYesterday] = useState(false);
  const [yesterdayMeals, setYesterdayMeals] = useState([]);
  const [frequentFoods, setFrequentFoods] = useState([]);
  const [dayWorkoutCal, setDayWorkoutCal] = useState(0);
  const [dismissMissed, setDismissMissed] = useState(false);

  const showToast = (msg) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(''), 2600);
  };

  // Fetch top frequent foods from last 30 days of meals (A1: zero-AI quick add)
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    const since30 = shiftDateString(today, -29);
    supabase
      .from('meals')
      .select('food_name, calories, protein_g, carbs_g, fat_g')
      .gte('log_date', since30)
      .order('created_at', { ascending: false })
      .limit(150)
      .then(({ data }) => {
        if (!Array.isArray(data)) return;
        const counts = new Map();
        data.forEach((m) => {
          const name = String(m?.food_name || '').trim();
          if (!name) return;
          const prev = counts.get(name);
          if (prev) {
            prev.count += 1;
          } else {
            counts.set(name, {
              id: `freq-${name}`,
              food_name: name,
              calories: Number(m.calories || 0),
              protein_g: Number(m.protein_g || 0),
              carbs_g: Number(m.carbs_g || 0),
              fat_g: Number(m.fat_g || 0),
              count: 1
            });
          }
        });
        const sorted = Array.from(counts.values())
          .sort((a, b) => b.count - a.count)
          .slice(0, 10);
        setFrequentFoods(sorted);
      });
  }, [today]);

  // Check yesterday's meals (for missed reminder OR 1-tap "Copy Yesterday" A2)
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || logDate !== today) {
      setMissedYesterday(false);
      setYesterdayMeals([]);
      return;
    }
    const yest = shiftDateString(today, -1);
    supabase
      .from('meals')
      .select('food_name, calories, protein_g, carbs_g, fat_g, meal_type')
      .eq('log_date', yest)
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        const list = Array.isArray(data) ? data : [];
        setYesterdayMeals(list);
        setMissedYesterday(list.length === 0);
      });
  }, [logDate, today]);

  // Load dates that have meals in the currently viewed calendar month
  const fetchMonthMealDots = useCallback(async () => {
    if (!calOpen || !isSupabaseConfigured || !supabase) return;
    const startStr = `${calMonth.year}-${String(calMonth.month + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(calMonth.year, calMonth.month + 1, 0).getDate();
    const endStr = `${calMonth.year}-${String(calMonth.month + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    const { data } = await supabase
      .from('meals')
      .select('log_date')
      .gte('log_date', startStr)
      .lte('log_date', endStr);
    if (data) {
      setLoggedDatesInMonth(new Set(data.map((r) => r.log_date)));
    }
  }, [calOpen, calMonth]);

  useEffect(() => {
    fetchMonthMealDots();
  }, [fetchMonthMealDots]);

  // Keep active day pill visible when day picker opens or date changes
  useEffect(() => {
    if (!dayPickerOpen) return;
    const activeBtn = dayStripRef.current?.querySelector('.iphone-day-pill.active');
    if (activeBtn) {
      activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [logDate, dayPickerOpen]);

  const fetchDayData = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) return;
    const seq = ++fetchSeqRef.current;
    setLoadingDay(true);
    setLoadError('');
    try {
      const [{ data: mealsData, error: mealsErr }, { data: workoutData }] = await Promise.all([
        supabase
          .from('meals')
          .select('*')
          .eq('log_date', logDate)
          .order('created_at', { ascending: true }),
        supabase
          .from('workouts')
          .select('calories_burned')
          .eq('workout_date', logDate)
      ]);

      if (mealsErr) throw mealsErr;
      if (seq !== fetchSeqRef.current) return;
      setMeals(mealsData || []);
      const burned = Array.isArray(workoutData)
        ? workoutData.reduce((s, w) => s + Number(w.calories_burned || 0), 0)
        : 0;
      setDayWorkoutCal(burned);
    } catch {
      if (seq !== fetchSeqRef.current) return;
      setLoadError('โหลดข้อมูลมื้ออาหารไม่สำเร็จ ลองดึงหน้าจอลงเพื่อรีเฟรช');
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoadingDay(false);
      }
    }
  }, [logDate]);

  useEffect(() => {
    fetchDayData();
    setExpandedMealId(null);

    if (!isSupabaseConfigured || !supabase) return undefined;
    const channel = supabase
      .channel(`daily-${logDate}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'meals', filter: `log_date=eq.${logDate}` },
        () => fetchDayData()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchDayData, logDate]);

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

  // Combine my_foods + frequent foods from meals history (deduped)
  const combinedSuggestions = useMemo(() => {
    const safeMy = Array.isArray(myFoods) ? myFoods : [];
    const seen = new Set(safeMy.map((f) => String(f?.food_name || '').trim().toLowerCase()));
    const merged = [...safeMy];
    frequentFoods.forEach((f) => {
      const key = f.food_name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(f);
      }
    });
    return merged;
  }, [myFoods, frequentFoods]);

  const filteredSuggestions = useMemo(() => {
    const q = foodText
      .replace(/7-11/g, '__SEVEN__')
      .replace(/\d+(?:\.\d+)?/g, '')
      .replace(/__SEVEN__/g, '7-11')
      .trim()
      .toLowerCase();
    if (!q) return combinedSuggestions;
    return combinedSuggestions.filter((f) =>
      String(f?.food_name ?? '').toLowerCase().includes(q)
    );
  }, [foodText, combinedSuggestions]);

  const typedQty = useMemo(() => {
    const q = extractFoodQty(foodText);
    return q > 0 ? q : 1;
  }, [foodText]);

  const targetCal = Number(goals.target_calories || 1800);
  const targetPro = Number(goals.target_protein_g || 120);
  const effectiveTargetCal = targetCal + Math.round(dayWorkoutCal * 0.5);
  const calPct = Math.round((totals.calories / effectiveTargetCal) * 100);
  const calLeft = Math.max(0, effectiveTargetCal - totals.calories);

  // Specific actionable daily nutrition feedback using my_foods + today's workout + body goals
  const dailyCoach = useMemo(() => {
    if (meals.length === 0) {
      if (dayWorkoutCal > 0) {
        return {
          tone: 'info',
          text: `วันนี้ออกกำลังกายเผาผลาญ ${dayWorkoutCal} kcal อย่าลืมเติมโปรตีนให้ถึงเป้า ${targetPro}g`
        };
      }
      return null;
    }
    const proDeficit = Math.round(targetPro - totals.protein);
    const overCal = Math.round(totals.calories - effectiveTargetCal);
    const hourNow = new Date().getHours();
    const isToday = logDate === today;

    // Pick best high-protein items from user's own my_foods that fit remaining calories
    const smartPicks = (Array.isArray(myFoods) ? myFoods : [])
      .filter((f) => Number(f?.protein_g || 0) >= 6 && Number(f?.calories || 0) <= Math.max(calLeft + 80, 250))
      .sort((a, b) => Number(b.protein_g || 0) / Math.max(1, Number(b.calories || 1)) - Number(a.protein_g || 0) / Math.max(1, Number(a.calories || 1)))
      .slice(0, 2)
      .map((f) => `${f.food_name} (+${f.protein_g}g)`);

    const pickText =
      smartPicks.length > 0
        ? smartPicks.join(' หรือ ')
        : 'นมโปรตีน 7-11 (+28g) หรือ ไข่ต้ม 2 ฟอง (+13g)';

    if (overCal > 100) {
      return {
        tone: 'over',
        text: `กินเกินเป้า +${overCal} kcal แล้ว มื้อถัดไปเน้นผักหรือโปรตีนไขมันต่ำ งดของทอดและน้ำหวาน`
      };
    }

    if (proDeficit >= 25 && totals.calories >= effectiveTargetCal * 0.5) {
      return {
        tone: 'warn',
        text: `ขาดโปรตีนอีก ${proDeficit}g (เหลือ ${calLeft} kcal) แนะนำ ${pickText}`
      };
    }

    if (totals.calories < effectiveTargetCal * 0.65 && (!isToday || hourNow >= 18)) {
      return {
        tone: 'warn',
        text: `วันนี้กินน้อยไป ขาดอีก ${calLeft} kcal เสี่ยงเผาผลาญตก แนะนำเติม ${pickText}`
      };
    }

    if (totals.calories >= effectiveTargetCal * 0.85 && proDeficit <= 15) {
      return {
        tone: 'good',
        text:
          dayWorkoutCal > 0
            ? `วันนี้คุมแคลและโปรตีนได้พอดีเป้า (+ออกกำลังกาย ${dayWorkoutCal} kcal)`
            : 'วันนี้คุมแคลอรีและโปรตีนได้พอดีเป้าแล้ว'
      };
    }

    return null;
  }, [meals.length, totals, effectiveTargetCal, targetPro, calLeft, logDate, today, dayWorkoutCal, myFoods]);

  const handleNotepadSubmit = async (e) => {
    e.preventDefault();
    const raw = foodText.trim();
    if (!raw || parsing) return;
    if (!supabase) {
      setParseError('ยังไม่ได้เชื่อมต่อ Supabase');
      return;
    }

    setParsing(true);
    setParseError('');

    // 1) Check exact match in my_foods / frequent foods (0ms, 0 AI quota)
    const strippedInput = raw
      .replace(/7-11/g, '__SEVEN__')
      .replace(/\d+(?:\.\d+)?/g, '')
      .replace(/(?:ลูก|ฟอง|จาน|ชาม|ถ้วย|ขวด|กล่อง|ชิ้น|ไม้|คำ|ทัพพี|ซอง|แก้ว|กระป๋อง)/g, '')
      .replace(/__SEVEN__/g, '7-11')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    const localExact = combinedSuggestions.find(
      (f) => String(f?.food_name || '').trim().toLowerCase() === strippedInput
    );
    if (localExact && !/[,+]/.test(raw)) {
      try {
        const qty = extractFoodQty(raw);
        const baseQty = extractFoodQty(localExact.food_name);
        const ratio = (qty || 1) / (baseQty || 1);
        const finalName =
          qty !== 1 ? replaceFoodQty(localExact.food_name, qty) : localExact.food_name;
        const { error } = await supabase.from('meals').insert({
          log_date: logDate,
          meal_type: 'general',
          raw_text: raw,
          food_name: finalName,
          calories: Math.round(Number(localExact.calories || 0) * ratio),
          protein_g: Number((Number(localExact.protein_g || 0) * ratio).toFixed(1)),
          carbs_g: Number((Number(localExact.carbs_g || 0) * ratio).toFixed(1)),
          fat_g: Number((Number(localExact.fat_g || 0) * ratio).toFixed(1)),
          is_edited: false
        });
        if (!error) {
          setFoodText('');
          setManualOpen(false);
          setParseError('');
          fetchDayData();
          reloadCoach();
          setParsing(false);
          return;
        }
      } catch {
        // fall through
      }
    }

    // 2) Check client-side AI cache (0ms & 0 API quota for repeated exact inputs)
    const cacheKey = raw.toLowerCase();
    const cachedItems = getCachedAiItems(cacheKey);
    if (cachedItems && cachedItems.length > 0) {
      try {
        const rows = cachedItems.map((item) => ({
          log_date: logDate,
          meal_type: 'general',
          raw_text: raw,
          food_name: (item.food_name || raw).trim(),
          calories: Math.round(Number(item.calories) || 0),
          protein_g: Number(item.protein_g || 0),
          carbs_g: Number(item.carbs_g || 0),
          fat_g: Number(item.fat_g || 0),
          is_edited: false
        }));
        const { error } = await supabase.from('meals').insert(rows);
        if (error) throw error;
        setFoodText('');
        setManualOpen(false);
        setParseError('');
        fetchDayData();
        setParsing(false);
        return;
      } catch {
        // fall through to live API if needed
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);

    try {
      const hour = new Date().getHours();
      const autoMealType =
        hour < 10 ? 'breakfast' : hour < 15 ? 'lunch' : hour < 21 ? 'dinner' : 'snack';
      const res = await fetch('/api/parse-food', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: raw,
          myFoods,
          context: buildAiContext(coachCtx, autoMealType)
        }),
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errCode = data?.code || data?.error || 'overloaded';
        throw new Error(errCode);
      }
      if (!Array.isArray(data.items) || data.items.length === 0) {
        throw new Error('no_food');
      }

      const checked = validateParsedItems({
        items: data.items,
        targets: coachCtx.targets,
        summary: coachCtx.today,
        history: coachCtx.history
      });
      if (checked.items.length === 0) {
        throw new Error('ไม่พบรายการอาหารที่ถูกต้อง');
      }

      if (checked.needsConfirm) {
        setPendingCheck({ ...checked, rawText: raw, mealType: autoMealType });
        return;
      }

      setCachedAiItems(cacheKey, stripFlags(checked.items));

      const rows = stripFlags(checked.items).map((item) => ({
        log_date: logDate,
        meal_type: autoMealType,
        raw_text: raw,
        food_name: (item.food_name || raw).trim(),
        calories: Math.round(Number(item.calories) || 0),
        protein_g: Number(item.protein_g || 0),
        carbs_g: Number(item.carbs_g || 0),
        fat_g: Number(item.fat_g || 0),
        is_edited: false
      }));

      const { error } = await supabase.from('meals').insert(rows);
      if (error) throw error;

      setFoodText('');
      setManualOpen(false);
      setParseError('');
      fetchDayData();
      reloadCoach();
    } catch (err) {
      const code = err.name === 'AbortError' ? 'timeout' : err.message;
      setParseError(formatAiError(code));
    } finally {
      clearTimeout(timeoutId);
      setParsing(false);
    }
  };

  const handleManualAdd = async (e) => {
    e.preventDefault();
    if (!supabase || !manualForm.food_name.trim() || savingMeal) return;
    setSavingMeal(true);
    try {
      const { error } = await supabase.from('meals').insert({
        log_date: logDate,
        meal_type: 'general',
        raw_text: manualForm.food_name.trim(),
        food_name: manualForm.food_name.trim(),
        calories: Math.round(Number(manualForm.calories) || 0),
        protein_g: Number(manualForm.protein_g) || 0,
        carbs_g: Number(manualForm.carbs_g) || 0,
        fat_g: Number(manualForm.fat_g) || 0,
        is_edited: true
      });
      if (error) throw error;
      setManualForm({ food_name: '', calories: '', protein_g: '', carbs_g: '', fat_g: '' });
      setManualOpen(false);
      setFoodText('');
      setParseError('');
      fetchDayData();
    } catch {
      setParseError('เพิ่มรายการไม่สำเร็จ ลองใหม่อีกครั้ง');
    } finally {
      setSavingMeal(false);
    }
  };

  const handleQuickAdd = async (food) => {
    if (!supabase || savingMeal || !food?.food_name) return;
    setSavingMeal(true);
    try {
      const mult = typedQty || 1;
      const baseQty = extractFoodQty(food.food_name);
      const ratio = mult / (baseQty || 1);
      const finalName =
        mult !== 1 ? replaceFoodQty(food.food_name, mult) : food.food_name;

      const { error } = await supabase.from('meals').insert({
        log_date: logDate,
        meal_type: 'general',
        raw_text: finalName,
        food_name: finalName,
        calories: Math.round(Number(food.calories || 0) * ratio),
        protein_g: Number((Number(food.protein_g || 0) * ratio).toFixed(1)),
        carbs_g: Number((Number(food.carbs_g || 0) * ratio).toFixed(1)),
        fat_g: Number((Number(food.fat_g || 0) * ratio).toFixed(1)),
        is_edited: false
      });
      if (error) throw error;
      setFoodText('');
      setManualOpen(false);
      setParseError('');
      showToast(`+ ${finalName}`);
      fetchDayData();
    } catch {
      setParseError('เพิ่มเมนูประจำไม่สำเร็จ ลองใหม่อีกครั้ง');
    } finally {
      setSavingMeal(false);
    }
  };

  const toggleExpandMeal = (meal) => {
    if (expandedMealId === meal.id) {
      setExpandedMealId(null);
      editBaseRef.current = null;
      return;
    }
    setExpandedMealId(meal.id);
    const baseQty = extractFoodQty(meal.food_name);
    editMacrosTouchedRef.current = false;
    editBaseRef.current = {
      origName: String(meal.food_name || '').trim(),
      qty: baseQty,
      calories: Number(meal.calories || 0),
      protein_g: Number(meal.protein_g || 0),
      carbs_g: Number(meal.carbs_g || 0),
      fat_g: Number(meal.fat_g || 0)
    };
    setEditMealForm({
      food_name: meal.food_name,
      calories: meal.calories,
      protein_g: meal.protein_g,
      carbs_g: meal.carbs_g,
      fat_g: meal.fat_g
    });
  };

  const applyScaledMealQty = (newName, newQty) => {
    const base = editBaseRef.current;
    if (!base || !base.qty || !newQty || newQty <= 0) {
      setEditMealForm((prev) => ({ ...prev, food_name: newName }));
      return;
    }
    const ratio = newQty / base.qty;
    setEditMealForm({
      food_name: newName,
      calories: Math.round(base.calories * ratio),
      protein_g: Number((base.protein_g * ratio).toFixed(1)),
      carbs_g: Number((base.carbs_g * ratio).toFixed(1)),
      fat_g: Number((base.fat_g * ratio).toFixed(1))
    });
  };

  const handleEditMealNameChange = (newName) => {
    const newQty = extractFoodQty(newName);
    const prevQty = extractFoodQty(editMealForm.food_name);
    if (newQty !== prevQty && newQty > 0) {
      applyScaledMealQty(newName, newQty);
    } else {
      setEditMealForm((prev) => ({ ...prev, food_name: newName }));
    }
  };

  const handleStepMealQty = (delta) => {
    const curQty = extractFoodQty(editMealForm.food_name);
    const nextQty = Math.max(0.5, Number((curQty + delta).toFixed(1)));
    const nextName = replaceFoodQty(editMealForm.food_name, nextQty);
    applyScaledMealQty(nextName, nextQty);
  };

  const stripNumbersForCompare = (s) =>
    String(s || '')
      .replace(/7-11/g, '__SEVEN__')
      .replace(/\d+(?:\.\d+)?/g, '')
      .replace(/\s+/g, '')
      .toLowerCase();

  const recalcEditedMealWithAi = async (foodNameText) => {
    const res = await fetch('/api/parse-food', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: foodNameText, myFoods })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.items) || data.items.length === 0) {
      throw new Error(data?.code || data?.error || 'overloaded');
    }
    const merged = data.items.reduce(
      (acc, it) => ({
        calories: acc.calories + Math.round(Number(it.calories || 0)),
        protein_g: Number((acc.protein_g + Number(it.protein_g || 0)).toFixed(1)),
        carbs_g: Number((acc.carbs_g + Number(it.carbs_g || 0)).toFixed(1)),
        fat_g: Number((acc.fat_g + Number(it.fat_g || 0)).toFixed(1))
      }),
      { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
    );
    return merged;
  };

  const handleRecalcEditClick = async () => {
    const name = String(editMealForm.food_name || '').trim();
    if (!name || recalcBusy) return;
    setRecalcBusy(true);
    setParseError('');
    try {
      const merged = await recalcEditedMealWithAi(name);
      const newQty = extractFoodQty(name);
      editBaseRef.current = {
        origName: name,
        qty: newQty,
        ...merged
      };
      editMacrosTouchedRef.current = false;
      setEditMealForm((prev) => ({ ...prev, ...merged }));
      showToast('คำนวณค่าโภชนาการใหม่แล้ว');
    } catch (err) {
      setParseError(formatAiError(err.message));
    } finally {
      setRecalcBusy(false);
    }
  };

  const handleSaveEditMeal = async (mealId) => {
    if (!supabase || recalcBusy) return;
    const newName = String(editMealForm.food_name || '').trim();
    if (!newName) return;

    let finalVals = {
      food_name: newName,
      calories: Math.round(Number(editMealForm.calories) || 0),
      protein_g: Number(editMealForm.protein_g) || 0,
      carbs_g: Number(editMealForm.carbs_g) || 0,
      fat_g: Number(editMealForm.fat_g) || 0
    };

    // If the user changed the food words (e.g. "ลูกชิ้น" -> "ลูกชิ้นทอด") without editing macro numbers manually,
    // automatically recalculate nutrition with AI before saving!
    const origName = editBaseRef.current?.origName || '';
    const wordsChanged =
      stripNumbersForCompare(newName) !== stripNumbersForCompare(origName);
    if (wordsChanged && !editMacrosTouchedRef.current) {
      setRecalcBusy(true);
      setParseError('');
      try {
        const merged = await recalcEditedMealWithAi(newName);
        finalVals = { food_name: newName, ...merged };
      } catch (err) {
        setParseError(formatAiError(err.message));
        setRecalcBusy(false);
        return;
      } finally {
        setRecalcBusy(false);
      }
    }

    const { error } = await supabase
      .from('meals')
      .update({
        ...finalVals,
        is_edited: true
      })
      .eq('id', mealId);

    if (error) {
      setParseError(`แก้ไขไม่สำเร็จ: ${error.message}`);
      return;
    }
    setExpandedMealId(null);
    showToast('อัปเดตตัวเลขแล้ว');
    fetchDayData();
    reloadCoach();
  };

  const handleCopyYesterday = async () => {
    if (!supabase || savingMeal || yesterdayMeals.length === 0) return;
    setSavingMeal(true);
    try {
      const rows = yesterdayMeals.map((m) => ({
        log_date: logDate,
        meal_type: m.meal_type || 'general',
        raw_text: m.food_name,
        food_name: m.food_name,
        calories: Number(m.calories || 0),
        protein_g: Number(m.protein_g || 0),
        carbs_g: Number(m.carbs_g || 0),
        fat_g: Number(m.fat_g || 0),
        is_edited: false
      }));
      const { error } = await supabase.from('meals').insert(rows);
      if (error) throw error;
      showToast(`คัดลอก ${rows.length} รายการจากเมื่อวานแล้ว`);
      fetchDayData();
    } catch {
      setParseError('คัดลอกมื้อเมื่อวานไม่สำเร็จ');
    } finally {
      setSavingMeal(false);
    }
  };

  const handleDeleteMeal = async (meal) => {
    if (!supabase || savingMeal || !meal?.id) return;
    setSavingMeal(true);
    try {
      const { error } = await supabase.from('meals').delete().eq('id', meal.id);
      if (!error) {
        setExpandedMealId(null);
        setUndoMeal(meal);
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setUndoMeal(null), 5000);
        fetchDayData();
      }
    } finally {
      setSavingMeal(false);
    }
  };

  const handleUndoDelete = async () => {
    if (!supabase || !undoMeal) return;
    const restore = undoMeal;
    setUndoMeal(null);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    await supabase.from('meals').insert({
      log_date: restore.log_date || logDate,
      meal_type: restore.meal_type || 'general',
      raw_text: restore.raw_text || restore.food_name,
      food_name: restore.food_name,
      calories: Number(restore.calories || 0),
      protein_g: Number(restore.protein_g || 0),
      carbs_g: Number(restore.carbs_g || 0),
      fat_g: Number(restore.fat_g || 0),
      is_edited: Boolean(restore.is_edited)
    });
    fetchDayData();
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

  const handleConfirmPendingCheck = async () => {
    if (!supabase || !pendingCheck || savingMeal) return;
    setSavingMeal(true);
    try {
      const rows = stripFlags(pendingCheck.items).map((item) => ({
        log_date: logDate,
        meal_type: pendingCheck.mealType || 'general',
        raw_text: pendingCheck.rawText || item.food_name,
        food_name: item.food_name,
        calories: item.calories,
        protein_g: item.protein_g,
        carbs_g: item.carbs_g,
        fat_g: item.fat_g,
        is_edited: false
      }));
      const { error } = await supabase.from('meals').insert(rows);
      if (error) throw error;
      setPendingCheck(null);
      setFoodText('');
      setParseError('');
      fetchDayData();
      reloadCoach();
    } catch {
      setParseError('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
    } finally {
      setSavingMeal(false);
    }
  };

  // Camera / Photo AI food & 7-11 label analyzer
  const handlePhotoSelected = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || parsing) return;
    if (!supabase) {
      setParseError('ยังไม่ได้เชื่อมต่อ Supabase');
      return;
    }

    setParsing(true);
    setParseError('');
    showToast('กำลังวิเคราะห์รูปภาพ...');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    try {
      const { base64, mimeType } = await compressImageToBase64(file, 1024, 0.8);
      const res = await fetch('/api/parse-food', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: foodText.trim(),
          imageBase64: base64,
          mimeType,
          myFoods
        }),
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.code || data?.error || 'overloaded');
      if (!Array.isArray(data.items) || data.items.length === 0) {
        throw new Error('no_food');
      }

      const rows = data.items.map((item) => ({
        log_date: logDate,
        meal_type: 'general',
        raw_text: '[photo]',
        food_name: (item.food_name || 'อาหารจากรูป').trim(),
        calories: Math.round(Number(item.calories) || 0),
        protein_g: Number(item.protein_g || 0),
        carbs_g: Number(item.carbs_g || 0),
        fat_g: Number(item.fat_g || 0),
        is_edited: false
      }));

      const { error } = await supabase.from('meals').insert(rows);
      if (error) throw error;

      setFoodText('');
      setManualOpen(false);
      setParseError('');
      showToast(`เพิ่ม ${rows.length} รายการจากรูปแล้ว`);
      fetchDayData();
    } catch (err) {
      setParseError(formatAiError(err.name === 'AbortError' ? 'timeout' : err.message));
    } finally {
      clearTimeout(timeoutId);
      setParsing(false);
    }
  };

  const showSuggestBar =
    combinedSuggestions.length > 0 && (inputFocused || foodText.trim().length > 0);

  // Recent 4 days window (3 days back + today) for the iPhone-style horizontal strip
  const recentDays = useMemo(() => {
    const list = [-3, -2, -1, 0].map((offset) => shiftDateString(today, offset));
    if (!list.includes(logDate)) {
      return [logDate, ...list];
    }
    return list;
  }, [today, logDate]);

  const calendarCells = useMemo(() => {
    const firstWeekday = new Date(calMonth.year, calMonth.month, 1).getDay();
    const totalDays = new Date(calMonth.year, calMonth.month + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
    for (let d = 1; d <= totalDays; d += 1) {
      const dateStr = `${calMonth.year}-${String(calMonth.month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ day: d, dateStr });
    }
    return cells;
  }, [calMonth]);

  const calMonthLabel = new Date(calMonth.year, calMonth.month, 1).toLocaleDateString('th-TH', {
    month: 'long',
    year: 'numeric'
  });

  return (
    <>
      {statusMsg && <div className="alert alert-success">{statusMsg}</div>}

      {/* MIST-Style Clean Notepad Surface */}
      <section className="mist-container">
        <div className="mist-topbar">
          <button
            type="button"
            className="mist-circle-btn"
            onClick={onOpenMenu}
            aria-label="เปิดเมนู"
          >
            =
          </button>

          {logDate !== today && (
            <button
              type="button"
              className="mist-goto-today"
              onClick={() => {
                setLogDate(today);
                setDayPickerOpen(false);
              }}
            >
              กลับวันนี้
            </button>
          )}

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              className={`mist-icon-btn ${manualOpen ? 'active' : ''}`}
              onClick={() => setManualOpen((v) => !v)}
            >
              {manualOpen ? '✕' : '+ กรอกเอง'}
            </button>
            <button
              type="button"
              className="mist-circle-btn"
              onClick={() => photoInputRef.current?.click()}
              disabled={parsing}
              aria-label="ถ่ายรูปอาหารหรือฉลาก 7-11"
            >
              📷
            </button>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              onChange={handlePhotoSelected}
              style={{ display: 'none' }}
            />
          </div>
        </div>

        <div className="mist-header">
          <button
            type="button"
            className="mist-day-btn"
            onClick={() => setDayPickerOpen((v) => !v)}
          >
            <h2 className="notepad-day">
              {logDate === today ? 'วันนี้' : getThaiDayName(logDate)}
            </h2>
            {(dayPickerOpen || totals.calories > 0 || logDate !== today) && (
              <div className="notepad-cals-sub">
                {totals.calories.toLocaleString()} cals
              </div>
            )}
          </button>
        </div>

        {/* MIST Tap-to-Open Horizontal Day Picker Bar */}
        {dayPickerOpen && (
          <div className="iphone-day-bar">
            <div className="iphone-day-strip" ref={dayStripRef}>
              <button
                type="button"
                className="iphone-day-pill history-link"
                onClick={() => {
                  const [y, m] = logDate.split('-').map(Number);
                  setCalMonth({ year: y, month: m - 1 });
                  setCalOpen(true);
                }}
              >
                ดูทั้งหมด
              </button>
              {recentDays.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`iphone-day-pill ${logDate === d ? 'active' : ''}`}
                  onClick={() => setLogDate(d)}
                >
                  {d === today ? 'วันนี้' : getShortThaiDay(d)}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="iphone-done-btn"
              onClick={() => setDayPickerOpen(false)}
            >
              เสร็จ
            </button>
          </div>
        )}

        {/* Optional Manual Entry Drawer */}
        {manualOpen && (
          <form
            onSubmit={handleManualAdd}
            style={{
              background: 'var(--surface-soft)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              padding: 12,
              marginBottom: 14,
              display: 'flex',
              flexDirection: 'column',
              gap: 8
            }}
          >
            <strong style={{ fontSize: 15 }}>กรอกรายการอาหารเอง</strong>
            <input
              className="input"
              placeholder="ชื่ออาหาร เช่น ข้าวไข่เจียว"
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
            <button type="submit" className="btn btn-primary btn-block">
              + เพิ่มรายการนี้
            </button>
          </form>
        )}

        {loadError && (
          <div className="alert alert-error" style={{ marginBottom: 8 }}>
            {loadError}
          </div>
        )}

        {/* Food Lines */}
        <div className="notepad-lines">
          {loadingDay && meals.length === 0 && (
            <div className="muted" style={{ padding: '8px 0' }}>
              กำลังโหลด...
            </div>
          )}

          {meals.map((meal) => {
            const isExpanded = expandedMealId === meal.id;
            return (
              <div key={meal.id} className="notepad-row">
                <button
                  type="button"
                  className="notepad-row-main"
                  onClick={() => toggleExpandMeal(meal)}
                >
                  <span className="notepad-row-name">
                    {meal.food_name}
                    {meal.is_edited ? (
                      <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>
                        (แก้แล้ว)
                      </span>
                    ) : null}
                  </span>
                  <span className="notepad-row-cal">{meal.calories}</span>
                </button>

                {isExpanded && (
                  <div className="notepad-row-detail">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8
                      }}
                    >
                      <div className="muted" style={{ fontSize: 13 }}>
                        โปรตีน {editMealForm.protein_g}g • คาร์บ {editMealForm.carbs_g}g • ไขมัน{' '}
                        {editMealForm.fat_g}g
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleStepMealQty(-0.5)}
                        >
                          -0.5
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleStepMealQty(1)}
                        >
                          +1
                        </button>
                      </div>
                    </div>
                    <input
                      className="input"
                      value={editMealForm.food_name}
                      onChange={(e) => handleEditMealNameChange(e.target.value)}
                    />
                    <div className="grid-4">
                      <div>
                        <label className="field-label">kcal</label>
                        <input
                          type="number"
                          className="input"
                          value={editMealForm.calories}
                          onChange={(e) => {
                            editMacrosTouchedRef.current = true;
                            setEditMealForm({ ...editMealForm, calories: e.target.value });
                          }}
                        />
                      </div>
                      <div>
                        <label className="field-label">โปรตีน</label>
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={editMealForm.protein_g}
                          onChange={(e) => {
                            editMacrosTouchedRef.current = true;
                            setEditMealForm({ ...editMealForm, protein_g: e.target.value });
                          }}
                        />
                      </div>
                      <div>
                        <label className="field-label">คาร์บ</label>
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={editMealForm.carbs_g}
                          onChange={(e) => {
                            editMacrosTouchedRef.current = true;
                            setEditMealForm({ ...editMealForm, carbs_g: e.target.value });
                          }}
                        />
                      </div>
                      <div>
                        <label className="field-label">ไขมัน</label>
                        <input
                          type="number"
                          step="0.1"
                          className="input"
                          value={editMealForm.fat_g}
                          onChange={(e) => {
                            editMacrosTouchedRef.current = true;
                            setEditMealForm({ ...editMealForm, fat_g: e.target.value });
                          }}
                        />
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => handleSaveEditMeal(meal.id)}
                        disabled={recalcBusy}
                      >
                        {recalcBusy ? 'กำลังคำนวณ...' : 'บันทึก'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleRecalcEditClick}
                        disabled={recalcBusy}
                      >
                        ✨ คำนวณใหม่
                      </button>
                      <button
                        type="button"
                        className="btn btn-soft btn-sm"
                        onClick={() => handleSaveToMyFoods(meal)}
                      >
                        ⭐ จำไว้ในคลัง
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => handleDeleteMeal(meal)}
                      >
                        ลบ
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {/* Clean MIST open input line (subtle blue glow underline only while AI thinks) */}
          <form
            onSubmit={handleNotepadSubmit}
            className={`notepad-input-row ${parsing ? 'is-thinking' : ''}`}
          >
            <input
              ref={inputRef}
              type="text"
              className="notepad-input"
              placeholder={parsing ? 'กำลังคำนวณ...' : 'พิมพ์รายการอาหาร...'}
              value={foodText}
              onFocus={() => setInputFocused(true)}
              onBlur={() => setTimeout(() => setInputFocused(false), 180)}
              onChange={(e) => setFoodText(e.target.value)}
              disabled={parsing}
            />
            {foodText.trim() && (
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={parsing}
              >
                {parsing ? '...' : 'เพิ่ม'}
              </button>
            )}
          </form>

          {/* Anomaly Confirmation Dialog (when AI estimate looks unusually high or mismatched) */}
          {pendingCheck && (
            <div
              role="alertdialog"
              aria-label="ตรวจสอบก่อนบันทึก"
              className="card"
              style={{ marginTop: 10, padding: 12 }}
            >
              <strong style={{ fontSize: 15 }}>ตรวจสอบก่อนบันทึก</strong>
              <div className="meal-list" style={{ marginTop: 8, marginBottom: 10 }}>
                {pendingCheck.items.map((it, idx) => (
                  <div key={idx} className="meal-item" style={{ padding: 10 }}>
                    <div className="meal-top">
                      <strong>{it.food_name}</strong>
                      <strong>{it.calories} kcal</strong>
                    </div>
                    {it.flags.map((f) => (
                      <div key={f} className="muted" style={{ fontSize: 12 }}>
                        ⚠️ {FLAG_TEXT[f]}
                      </div>
                    ))}
                    {it.personal_median && (
                      <div className="muted" style={{ fontSize: 12 }}>
                        ปกติคุณบันทึกไว้ราว {it.personal_median} kcal
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  onClick={handleConfirmPendingCheck}
                  disabled={savingMeal}
                >
                  ยืนยันบันทึก
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPendingCheck(null)}
                >
                  ยกเลิก
                </button>
              </div>
            </div>
          )}

          {/* Undo Delete Toast (5s) */}
          {undoMeal && (
            <div className="coach-strip info" style={{ alignItems: 'center' }}>
              <span>ลบ "{undoMeal.food_name}" แล้ว</span>
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={handleUndoDelete}
              >
                เลิกทำ
              </button>
            </div>
          )}

          {/* 1-Tap Copy Yesterday (when today is empty and yesterday has meals) */}
          {logDate === today && meals.length === 0 && yesterdayMeals.length > 0 && (
            <div className="coach-strip info" style={{ alignItems: 'center' }}>
              <span>เมื่อวานบันทึกไว้ {yesterdayMeals.length} รายการ</span>
              <button
                type="button"
                className="btn btn-soft btn-sm"
                onClick={handleCopyYesterday}
                disabled={savingMeal}
              >
                คัดลอกเมื่อวาน
              </button>
            </div>
          )}

          {/* Specific Daily Coach Alert */}
          {dailyCoach && (
            <div className={`coach-strip ${dailyCoach.tone}`}>
              <span>{dailyCoach.text}</span>
            </div>
          )}

          {/* Missed Yesterday Reminder */}
          {missedYesterday && !dismissMissed && (
            <div className="coach-strip info">
              <button
                type="button"
                onClick={() => setLogDate(shiftDateString(today, -1))}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  textAlign: 'left',
                  padding: 0,
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: 13
                }}
              >
                เมื่อวานยังไม่ได้บันทึกอาหาร แตะเพื่อย้อนไปกรอก
              </button>
              <button
                type="button"
                onClick={() => setDismissMissed(true)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                  fontWeight: 700,
                  padding: '0 4px'
                }}
              >
                ✕
              </button>
            </div>
          )}
        </div>

        {parseError && (
          <div className="alert alert-warn" style={{ marginTop: 8 }}>
            {parseError}
          </div>
        )}
      </section>

      {/* MIST-Style Floating Suggestion Bar (appears while typing/focused) */}
      {showSuggestBar && filteredSuggestions.length > 0 && (
        <div className="mist-suggest-bar" role="listbox" aria-label="เมนูประจำแนะนำ">
          {filteredSuggestions.map((food, idx) => (
            <React.Fragment key={food.id}>
              {idx > 0 && <span className="mist-suggest-sep" />}
              <button
                type="button"
                className="mist-suggest-item"
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleQuickAdd(food);
                }}
              >
                <span>
                  {typedQty !== 1 ? `${food.food_name} ×${typedQty}` : food.food_name}
                </span>
                <span className="muted" style={{ fontSize: 12 }}>
                  {Math.round(Number(food.calories || 0) * typedQty)}
                </span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}

      {/* Mini Calendar Popup Modal */}
      {calOpen && (
        <div className="cal-modal-backdrop" onClick={() => setCalOpen(false)}>
          <div className="cal-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 10 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  setCalMonth((prev) =>
                    prev.month === 0
                      ? { year: prev.year - 1, month: 11 }
                      : { year: prev.year, month: prev.month - 1 }
                  )
                }
              >
                ◀
              </button>
              <strong style={{ fontSize: 16 }}>{calMonthLabel}</strong>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  setCalMonth((prev) =>
                    prev.month === 11
                      ? { year: prev.year + 1, month: 0 }
                      : { year: prev.year, month: prev.month + 1 }
                  )
                }
              >
                ▶
              </button>
            </div>

            <div className="cal-grid" style={{ marginBottom: 6 }}>
              {['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'].map((w) => (
                <div key={w} className="cal-weekday">
                  {w}
                </div>
              ))}
              {calendarCells.map((cell, idx) =>
                cell ? (
                  <button
                    key={cell.dateStr}
                    type="button"
                    className={`cal-day-btn ${cell.dateStr === today ? 'today' : ''} ${
                      cell.dateStr === logDate ? 'selected' : ''
                    }`}
                    onClick={() => {
                      setLogDate(cell.dateStr);
                      setCalOpen(false);
                    }}
                  >
                    <span>{cell.day}</span>
                    {loggedDatesInMonth.has(cell.dateStr) && <span className="cal-day-dot" />}
                  </button>
                ) : (
                  <div key={`empty-${idx}`} />
                )
              )}
            </div>

            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button
                type="button"
                className="btn btn-soft btn-sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setLogDate(today);
                  setCalOpen(false);
                }}
              >
                กลับวันนี้
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setCalOpen(false)}
              >
                ปิด
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Bottom Macro Summary Pill (tap to open CoachPanel) */}
      <div
        className="floating-macro-bar"
        role="button"
        tabIndex={0}
        onClick={() => onOpenCoach?.()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onOpenCoach?.();
        }}
        style={{ cursor: onOpenCoach ? 'pointer' : 'default' }}
      >
        <div className="floating-cal-group">
          <CalRing pct={calPct} over={totals.calories > effectiveTargetCal} />
          <div>
            <div className="floating-cal-main">
              {totals.calories.toLocaleString()} / {effectiveTargetCal.toLocaleString()} cals
            </div>
            <div className="floating-cal-left">
              เหลือ {calLeft.toLocaleString()} cals
              {dayWorkoutCal > 0 ? ` • วิ่ง ${dayWorkoutCal}` : ''}
            </div>
          </div>
        </div>

        <div className="floating-macros">
          <div className="floating-macro-item">
            <div className="floating-macro-val">{Math.round(totals.protein)}g</div>
            <div className="floating-macro-lbl">Protein</div>
          </div>
          <div className="floating-macro-item">
            <div className="floating-macro-val">{Math.round(totals.carbs)}g</div>
            <div className="floating-macro-lbl">Carbs</div>
          </div>
          <div className="floating-macro-item">
            <div className="floating-macro-val">{Math.round(totals.fat)}g</div>
            <div className="floating-macro-lbl">Fat</div>
          </div>
        </div>
      </div>
    </>
  );
}
