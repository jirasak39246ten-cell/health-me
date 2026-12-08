import React, { Component, useEffect, useState, useCallback } from 'react';
import ReactDOM from 'react-dom/client';
import './styles.css';
import { supabase, isSupabaseConfigured } from './supabaseClient.js';
import DailyLogModule from './DailyLogModule.jsx';
import WorkoutModule from './WorkoutModule.jsx';
import HealthReportModule from './HealthReportModule.jsx';

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="app-main">
          <div className="card">
            <h2 className="card-title">เกิดข้อผิดพลาดในแอป</h2>
            <p className="muted">{this.state.error?.message || 'Unknown error'}</p>
            <button
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              รีเฟรชหน้าเว็บ
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const DEFAULT_GOALS = {
  id: 1,
  target_weight_kg: 92.5,
  target_calories: 1800,
  target_protein_g: 120,
  alcohol_free_start_date: '2026-12-01'
};

const TAB_ORDER = ['daily', 'workout', 'report'];

function App() {
  const [activeTab, setActiveTab] = useState('daily');
  const [goals, setGoals] = useState(DEFAULT_GOALS);
  const [myFoods, setMyFoods] = useState([]);
  const [syncStatus, setSyncStatus] = useState('connecting');
  const [dbError, setDbError] = useState('');
  const touchStartRef = React.useRef(null);

  const loadSharedData = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase) {
      setSyncStatus('offline');
      return;
    }

    try {
      const [{ data: goalsData, error: goalsErr }, { data: foodsData, error: foodsErr }] =
        await Promise.all([
          supabase.from('health_goals').select('*').order('id', { ascending: true }).limit(1),
          supabase.from('my_foods').select('*').order('food_name', { ascending: true })
        ]);

      if (goalsErr) throw goalsErr;
      if (foodsErr) throw foodsErr;

      if (goalsData && goalsData.length > 0) {
        setGoals(goalsData[0]);
      }
      setMyFoods(foodsData || []);
      setSyncStatus('connected');
      setDbError('');
    } catch (err) {
      setSyncStatus('offline');
      setDbError(err.message || 'ไม่สามารถเชื่อมต่อ Supabase ได้');
    }
  }, []);

  useEffect(() => {
    loadSharedData();

    if (!isSupabaseConfigured || !supabase) return undefined;

    const channel = supabase
      .channel('health-me-shared-sync')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'my_foods' },
        () => loadSharedData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'health_goals' },
        () => loadSharedData()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadSharedData]);

  const handleTouchStart = (e) => {
    const target = e.target;
    if (
      target.closest('.chart-wrap, .mist-suggest-bar, input, textarea, select')
    ) {
      touchStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (e) => {
    if (!touchStartRef.current) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    touchStartRef.current = null;

    // Only trigger when clearly swiping horizontally
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;

    const idx = TAB_ORDER.indexOf(activeTab);
    if (dx < 0 && idx < TAB_ORDER.length - 1) {
      setActiveTab(TAB_ORDER[idx + 1]);
    } else if (dx > 0 && idx > 0) {
      setActiveTab(TAB_ORDER[idx - 1]);
    }
  };

  return (
    <div
      className="app-shell"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <header className="app-header">
        <div className="app-header-inner">
          <div className="brand">
            <div className="brand-icon">H</div>
            <div>
              <h1 className="brand-title">Health Me</h1>
              <div className="brand-subtitle">
                เป้า {goals.target_weight_kg} kg • {goals.target_calories} kcal •{' '}
                {goals.target_protein_g}g โปรตีน
              </div>
            </div>
          </div>
          <span className={`sync-badge ${syncStatus === 'connected' ? '' : 'offline'}`}>
            {syncStatus === 'connected' ? '● Synced' : '○ Setup'}
          </span>
        </div>
      </header>

      <main className="app-main">
        {!isSupabaseConfigured && (
          <div className="alert alert-warn">
            <strong>ยังไม่ได้ตั้งค่า Environment Variables:</strong> สร้างไฟล์ <code>.env</code>{' '}
            จาก <code>.env.example</code> แล้วใส่ <code>VITE_SUPABASE_URL</code> และ{' '}
            <code>VITE_SUPABASE_ANON_KEY</code> (หรือตั้งค่าใน Vercel) เพื่อเริ่มซิงค์ข้อมูล
          </div>
        )}

        {dbError && (
          <div className="alert alert-error">
            <strong>Supabase แจ้งเตือน:</strong> {dbError}
            <div className="muted" style={{ marginTop: 4 }}>
              ตรวจสอบว่าเปิดสิทธิ์ RLS Policy หรือปิด RLS ชั่วคราวสำหรับตารางใน Supabase แล้วหรือยัง
            </div>
          </div>
        )}

        {activeTab === 'daily' && (
          <DailyLogModule
            goals={goals}
            myFoods={myFoods}
            onRefreshShared={loadSharedData}
          />
        )}

        {activeTab === 'workout' && <WorkoutModule goals={goals} />}

        {activeTab === 'report' && (
          <HealthReportModule
            goals={goals}
            myFoods={myFoods}
            onRefreshShared={loadSharedData}
          />
        )}
      </main>

      <nav className="bottom-nav" aria-label="เมนูหลัก">
        <div className="bottom-nav-inner">
          <button
            type="button"
            className={`nav-btn ${activeTab === 'daily' ? 'active' : ''}`}
            onClick={() => setActiveTab('daily')}
          >
            <span className="nav-icon">🍽️</span>
            <span>บันทึกประจำวัน</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${activeTab === 'workout' ? 'active' : ''}`}
            onClick={() => setActiveTab('workout')}
          >
            <span className="nav-icon">🏃</span>
            <span>ออกกำลังกาย</span>
          </button>
          <button
            type="button"
            className={`nav-btn ${activeTab === 'report' ? 'active' : ''}`}
            onClick={() => setActiveTab('report')}
          >
            <span className="nav-icon">📊</span>
            <span>สรุปผล</span>
          </button>
        </div>
      </nav>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
