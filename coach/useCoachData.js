import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../supabaseClient.js';
import { buildCoachContext, parseDateString, shiftDate } from './engine.js';

const PROFILE_KEY = 'healthme_body_profile';
export const PROFILE_EVENT = 'healthme:profile-changed';

function loadBodyProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function useBodyProfile() {
  const [profile, setProfile] = useState(loadBodyProfile);
  useEffect(() => {
    const sync = () => setProfile(loadBodyProfile());
    window.addEventListener('storage', sync);
    window.addEventListener(PROFILE_EVENT, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(PROFILE_EVENT, sync);
    };
  }, []);
  return profile;
}

export function useCoachData({ date, goals, myFoods, catalog }) {
  const profile = useBodyProfile();
  const [rows, setRows] = useState({ meals: [], workouts: [], weightRows: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!supabase || !parseDateString(date)) return undefined;
    let cancelled = false;
    const from = shiftDate(date, -34);
    (async () => {
      setLoading(true);
      setError('');
      try {
        const [m, w, h] = await Promise.all([
          supabase
            .from('meals')
            .select('log_date,meal_type,food_name,calories,protein_g,carbs_g,fat_g')
            .gte('log_date', from)
            .lte('log_date', date)
            .order('log_date', { ascending: true })
            .limit(1500),
          supabase
            .from('workouts')
            .select('workout_date,calories_burned,duration_sec,activity_type,avg_hr')
            .gte('workout_date', from)
            .lte('workout_date', date)
            .limit(500),
          supabase.from('health_logs').select('*').limit(400)
        ]);
        const firstErr = m.error || w.error || h.error;
        if (firstErr) throw firstErr;
        if (cancelled) return;
        setRows({ meals: m.data ?? [], workouts: w.data ?? [], weightRows: h.data ?? [] });
      } catch (e) {
        console.error('coach load failed', e);
        if (!cancelled) setError('โหลดข้อมูลวิเคราะห์ไม่สำเร็จ');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [date, tick]);

  const ctx = useMemo(
    () => buildCoachContext({ date, profile, goals, myFoods, catalog, ...rows }),
    [date, profile, goals, myFoods, catalog, rows]
  );
  return { ctx, loading, error, reload };
}
